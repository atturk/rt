import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { api, errorMessage, unwrap } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { sendLessonZips } from '@/api/jobs'
import { SettingsGroup, SettingsRow } from '@/components/settings/ui'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { exportLessonsMultiple } from '@/lib/fileStatus'

type DesktopActionSpec = {
  id: string
  group: 'dati' | 'assistenza' | 'accesso' | 'applicazione'
  label: string
  buttonLabel: string
  description: string
  confirmTitle?: string
  confirmBody?: string
  variant?: 'outline' | 'destructive'
}

const DESKTOP_ACTIONS: DesktopActionSpec[] = [
  {
    id: 'apri_cartella_dati',
    group: 'dati',
    label: 'Apri cartella dati',
    buttonLabel: 'Apri',
    description: 'Apri la cartella con database, lezioni, audio e impostazioni.',
  },
  {
    id: 'mostra_registri',
    group: 'dati',
    label: 'Mostra registri',
    buttonLabel: 'Apri',
    description: 'Apri la cartella dei log per controllare o condividere dettagli tecnici.',
  },
  {
    id: 'backup',
    group: 'dati',
    label: 'Backup completo',
    buttonLabel: 'Crea backup',
    description: 'Salva una copia di sicurezza dei dati e delle impostazioni di RT.',
  },
  {
    id: 'esporta_tutto',
    group: 'dati',
    label: 'Esporta tutto',
    buttonLabel: 'Esporta tutto',
    description: 'Esporta tutte le lezioni in un unico archivio.',
  },
  {
    id: 'importa',
    group: 'dati',
    label: 'Importa archivio o backup',
    buttonLabel: 'Importa',
    description: 'Ripristina un backup di RT o importa archivi di lezioni.',
  },
  {
    id: 'ripristina_pre_aggiornamento',
    group: 'dati',
    label: 'Ripristina pre-aggiornamento',
    buttonLabel: 'Ripristina',
    description: 'Torna al salvataggio creato prima dell’ultimo aggiornamento.',
    confirmTitle: 'Ripristinare il backup pre-aggiornamento?',
    confirmBody: 'I dati attuali verranno sostituiti con quelli salvati prima dell’ultimo aggiornamento.',
  },
  {
    id: 'diagnostica',
    group: 'assistenza',
    label: 'Diagnostica',
    buttonLabel: 'Esegui',
    description: 'Controlla cartella dati, modelli configurati e connessione locale.',
  },
  {
    id: 'controlla_permessi',
    group: 'assistenza',
    label: 'Controlla permessi',
    buttonLabel: 'Controlla',
    description: 'Verifica i permessi di sistema per microfono e accesso ai file.',
  },
  {
    id: 'copia_token',
    group: 'accesso',
    label: 'Copia token',
    buttonLabel: 'Copia',
    description: 'Copia il codice di accesso locale per browser o altri dispositivi.',
  },
  {
    id: 'rigenera_token',
    group: 'accesso',
    label: 'Rigenera token',
    buttonLabel: 'Rigenera',
    description: 'Genera un nuovo codice di accesso invalidando quello precedente.',
    confirmTitle: 'Rigenerare il token locale?',
    confirmBody: 'I browser o dispositivi già collegati dovranno accedere di nuovo con il nuovo token.',
  },
  {
    id: 'apri_nel_browser',
    group: 'accesso',
    label: 'Apri nel browser',
    buttonLabel: 'Apri',
    description: 'Apri RT nel browser predefinito con l’accesso già pronto.',
  },
  {
    id: 'esci',
    group: 'applicazione',
    label: 'Chiudi RT',
    buttonLabel: 'Esci',
    description: 'Chiudi l’applicazione desktop e ferma il servizio locale.',
    confirmTitle: 'Chiudere RT?',
    confirmBody: 'L’applicazione e il worker locale verranno arrestati.',
    variant: 'destructive',
  },
]

const DESKTOP_GROUPS: Array<{ key: DesktopActionSpec['group']; title: string }> = [
  { key: 'dati', title: 'Dati e backup' },
  { key: 'assistenza', title: 'Assistenza' },
  { key: 'accesso', title: 'Accesso e finestra' },
  { key: 'applicazione', title: 'Applicazione' },
]

function useDesktopAdvancedBridge() {
  const [actions, setActions] = useState<Set<string> | null>(null)
  const [hasBridge, setHasBridge] = useState(() => Boolean(typeof window !== 'undefined' && window.pywebview?.api?.azione_avanzata))

  useEffect(() => {
    let active = true
    const sync = async () => {
      const apiBridge = window.pywebview?.api
      const supported = Boolean(apiBridge?.azione_avanzata)
      if (!active) return
      setHasBridge(supported)
      if (!supported) {
        setActions(null)
        return
      }
      if (apiBridge?.azioni_avanzate) {
        try {
          const list = await apiBridge.azioni_avanzate()
          if (active && Array.isArray(list)) {
            setActions(new Set(list))
            return
          }
        } catch {
          /* Se azioni_avanzate fallisce, mostra comunque l'elenco desktop noto. */
        }
      }
      if (active) setActions(new Set(DESKTOP_ACTIONS.map((a) => a.id)))
    }
    void sync()
    const onReady = () => void sync()
    window.addEventListener('pywebviewready', onReady)
    return () => {
      active = false
      window.removeEventListener('pywebviewready', onReady)
    }
  }, [])

  return { hasBridge, actions }
}

/**
 * Sezione Impostazioni -> Avanzate: sostituisce il vecchio menu nativo RT su macOS/Windows
 * e in browser espone soltanto le azioni realmente disponibili via API.
 */
export function AvanzateSection() {
  const { hasBridge, actions } = useDesktopAdvancedBridge()
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<DesktopActionSpec | null>(null)

  async function runDesktopAction(id: string) {
    const fn = window.pywebview?.api?.azione_avanzata
    if (!fn) return
    setBusyAction(id)
    setError(null)
    setNotice(null)
    try {
      const res = await fn(id)
      if (res?.errore) {
        setError(res.errore)
      } else if (res?.messaggio) {
        setNotice(res.messaggio)
      } else if (res?.percorso) {
        setNotice(`Completato: ${res.percorso}`)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div className="flex flex-col gap-6" data-testid="advanced-settings">
      {error && (
        <Alert tone="danger" className="flex items-center justify-between gap-2">
          <span>{error}</span>
          <Button variant="ghost" size="sm" onClick={() => setError(null)}>Chiudi</Button>
        </Alert>
      )}
      {notice && (
        <Alert tone="neutral" className="flex items-center justify-between gap-2">
          <span>{notice}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>Chiudi</Button>
        </Alert>
      )}

      {hasBridge ? (
        <>
          {DESKTOP_GROUPS.map((group) => {
            const visible = DESKTOP_ACTIONS.filter(
              (item) => item.group === group.key && (!actions || actions.has(item.id)),
            )
            if (visible.length === 0) return null
            return (
              <SettingsGroup key={group.key} title={group.title}>
                {visible.map((item) => (
                  <SettingsRow
                    key={item.id}
                    label={item.label}
                    description={item.description}
                    compactControl
                    control={
                      <Button
                        size="sm"
                        variant={item.variant === 'destructive' ? 'destructive' : 'outline'}
                        disabled={busyAction !== null}
                        data-testid={`advanced-action-${item.id}`}
                        onClick={() => {
                          if (item.confirmTitle) setPendingConfirm(item)
                          else void runDesktopAction(item.id)
                        }}
                      >
                        {busyAction === item.id ? 'Attendi…' : item.buttonLabel}
                      </Button>
                    }
                  />
                ))}
              </SettingsGroup>
            )
          })}
          <ConfirmDialog
            open={Boolean(pendingConfirm)}
            title={pendingConfirm?.confirmTitle ?? ''}
            confirmLabel={pendingConfirm?.buttonLabel ?? 'Conferma'}
            confirmDisabled={busyAction !== null}
            onCancel={() => setPendingConfirm(null)}
            onConfirm={() => {
              const target = pendingConfirm
              setPendingConfirm(null)
              if (target) void runDesktopAction(target.id)
            }}
          >
            {pendingConfirm?.confirmBody}
          </ConfirmDialog>
        </>
      ) : (
        <BrowserAdvancedActions onNotice={setNotice} onError={setError} />
      )}
    </div>
  )
}

function BrowserAdvancedActions({
  onNotice,
  onError,
}: {
  onNotice: (message: string | null) => void
  onError: (message: string | null) => void
}) {
  const lessons = useLessons()
  const readyIds = (lessons.data ?? []).filter((l) => l.phases.rewrite === 'VALID').map((l) => l.id)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importJobId, setImportJobId] = useState<string | null>(null)
  const [confirmQuit, setConfirmQuit] = useState(false)
  const [quitting, setQuitting] = useState(false)

  async function handleImportFiles(files: File[]) {
    if (files.length === 0) return
    setImporting(true)
    setImportJobId(null)
    onError(null)
    onNotice(null)
    try {
      const controller = new AbortController()
      const accepted = await sendLessonZips(files, () => undefined, controller.signal)
      setImportJobId(accepted.job_id)
      onNotice('Importazione avviata.')
    } catch (err) {
      onError(errorMessage(err))
    } finally {
      setImporting(false)
    }
  }

  async function handleQuit() {
    setQuitting(true)
    onError(null)
    onNotice(null)
    try {
      await unwrap(api.POST('/api/v1/system/quit'))
      onNotice('Chiusura di RT avviata.')
    } catch (err) {
      onError(errorMessage(err))
    } finally {
      setQuitting(false)
      setConfirmQuit(false)
    }
  }

  return (
    <>
      <SettingsGroup title="Dati">
        <SettingsRow
          label="Esporta tutto"
          description={
            readyIds.length > 0
              ? `Scarica un archivio ZIP con tutte le ${readyIds.length} lezioni pronte.`
              : 'Nessuna lezione pronta da esportare al momento.'
          }
          compactControl
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={readyIds.length === 0}
              data-testid="advanced-action-esporta_tutto"
              onClick={() => {
                onError(null)
                void exportLessonsMultiple({ ids: readyIds, format: 'zip', name: 'Tutte le lezioni' })
              }}
            >
              Esporta tutto
            </Button>
          }
        />
        <SettingsRow
          label="Importa archivi di lezioni"
          description="Carica uno o più file ZIP esportati da RT."
          compactControl
          control={
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                multiple
                className="sr-only"
                data-testid="advanced-import-input"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  void handleImportFiles(files)
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={importing}
                data-testid="advanced-action-importa"
                onClick={() => fileInputRef.current?.click()}
              >
                {importing ? 'Invio…' : 'Importa'}
              </Button>
            </>
          }
        />
      </SettingsGroup>

      {importJobId && (
        <p className="text-meta text-muted-foreground">
          Puoi seguire l’avanzamento nei{' '}
          <Link to={`/job/${importJobId}`} className="font-semibold text-link hover:underline">
            dettagli del job
          </Link>
          .
        </p>
      )}

      <SettingsGroup title="Applicazione">
        <SettingsRow
          label="Chiudi RT"
          description="Ferma il server locale di RT (disponibile solo da questo computer)."
          compactControl
          control={
            <Button
              size="sm"
              variant="destructive"
              disabled={quitting}
              data-testid="advanced-action-esci"
              onClick={() => setConfirmQuit(true)}
            >
              Esci
            </Button>
          }
        />
      </SettingsGroup>

      <ConfirmDialog
        open={confirmQuit}
        title="Chiudere RT?"
        confirmLabel="Esci"
        confirmDisabled={quitting}
        onCancel={() => setConfirmQuit(false)}
        onConfirm={() => void handleQuit()}
      >
        Il servizio locale di RT verrà arrestato.
      </ConfirmDialog>
    </>
  )
}
