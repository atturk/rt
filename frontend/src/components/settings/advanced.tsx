import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { api, errorMessage, unwrap } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { sendLessonZips } from '@/api/jobs'
import { SettingsGroup, SettingsRow } from '@/components/settings/ui'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { copyFromRequest } from '@/lib/copyText'
import { isLoopback } from '@/lib/deviceLogin'
import { fetchExport } from '@/lib/fileExport'
import { exportLessonsMultiple, trackFileExport } from '@/lib/fileStatus'
import { RecentExportsButton } from '@/components/lessons/RecentExportsButton'
import { formatBytes } from '@/lib/jobs'
import type { DesktopActionConfirmation, DesktopActionResult, DiagnosticsReport } from '@/types/backup'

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
    description: 'Sostituisce lezioni e impostazioni con una collezione .rtdb.',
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
    description: 'Verifica i permessi di sistema per microfono (risposte a voce e dettatura nella Chat) e accesso ai file.',
  },
  {
    id: 'copia_token',
    group: 'accesso',
    label: 'Copia token',
    buttonLabel: 'Copia',
    description: 'Per script e strumenti per sviluppatori.',
  },
  {
    id: 'scollega_dispositivi',
    group: 'accesso',
    label: 'Scollega gli altri dispositivi',
    buttonLabel: 'Scollega',
    description: 'Disconnette telefoni e browser collegati senza cambiare il token.',
    confirmTitle: 'Scollegare gli altri dispositivi?',
    confirmBody: 'Telefoni e browser collegati dovranno inquadrare un nuovo QR.',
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

async function runDisconnectOthers(
  setBusy: (busy: boolean) => void,
  onNotice: (message: string | null) => void,
  onError: (message: string | null) => void,
) {
  setBusy(true)
  onError(null)
  onNotice(null)
  try {
    const data = await unwrap(api.POST('/api/v1/auth/sessions/scollega-altri'))
    onNotice(
      data.scollegati === 0
        ? 'Nessun altro dispositivo collegato.'
        : `Dispositivi scollegati: ${data.scollegati}.`,
    )
  } catch (err) {
    onError(errorMessage(err))
  } finally {
    setBusy(false)
  }
}

/**
 * Sezione Impostazioni -> Avanzate: sostituisce il vecchio menu nativo RT su macOS/Windows
 * e in browser espone soltanto le azioni realmente disponibili via API.
 */
export function AvanzateSection() {
  const { hasBridge, actions } = useDesktopAdvancedBridge()
  const onThisComputer = typeof window !== 'undefined' && isLoopback(window.location.origin)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [copiedToken, setCopiedToken] = useState(false)
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<DesktopActionSpec | null>(null)
  const [pendingServerConfirm, setPendingServerConfirm] = useState<DesktopActionConfirmation | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  function handleActionResult(id: string, res: DesktopActionResult | undefined) {
    if (!res) return
    if (res.login_code) {
      void fetch(`/login?code=${encodeURIComponent(res.login_code)}`, { credentials: 'same-origin' }).catch(() => {})
    }
    if (res.errore) {
      setError(res.errore)
      return
    }
    if (res.ok === false) {
      setError(res.messaggio ?? 'Operazione non riuscita.')
      return
    }
    if (res.conferma) {
      setPendingServerConfirm(res.conferma)
      return
    }
    if (res.diagnostica) {
      setDiagnostics(res.diagnostica)
      return
    }
    if (res.copiato || id === 'copia_token') {
      setCopiedToken(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedToken(false)
        copyTimerRef.current = null
      }, 2000)
      return
    }
    if (res.messaggio) {
      setNotice(res.messaggio)
    } else if (res.percorso) {
      setNotice(`Completato: ${res.percorso}`)
    }
  }

  async function runDesktopAction(id: string) {
    const fn = window.pywebview?.api?.azione_avanzata
    if (!fn) return
    setBusyAction(id)
    setError(null)
    setNotice(null)
    try {
      const res = await fn(id)
      handleActionResult(id, res)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusyAction(null)
    }
  }

  async function runConfirmedAction(confirm: DesktopActionConfirmation) {
    const fn = window.pywebview?.api?.conferma_azione
    if (!fn) return
    setBusyAction(confirm.azione)
    setError(null)
    setNotice(null)
    try {
      const res = await fn(confirm.azione, confirm.percorso)
      handleActionResult(confirm.azione, res)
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
            const visible = DESKTOP_ACTIONS.filter((item) => {
              if (item.group !== group.key) return false
              if (item.id === 'scollega_dispositivi' && !onThisComputer) return false
              return !actions || actions.has(item.id) || item.id === 'apri_nel_browser'
            })
            if (visible.length === 0 && group.key !== 'dati') return null
            const showCopyLogsAtEnd =
              group.key === 'dati' && !visible.some((item) => item.id === 'mostra_registri')
            return (
              <SettingsGroup key={group.key} title={group.title}>
                {visible.map((item) => {
                  const browserDisabled = item.id === 'apri_nel_browser' && actions !== null && !actions.has('apri_nel_browser')
                  const buttonLabel =
                    busyAction === item.id
                      ? 'Attendi…'
                      : item.id === 'copia_token' && copiedToken
                        ? 'Copiato ✓'
                        : item.buttonLabel
                  const description = browserDisabled ? (
                    <>
                      {item.description}{' '}
                      <span className="text-foreground" data-testid="browser-disabled-reason">
                        Serve l&apos;accesso dalla rete: attivalo in{' '}
                        <Link to="/impostazioni/accesso" className="font-medium text-link hover:underline">
                          Accesso da altri dispositivi
                        </Link>
                        .
                      </span>
                    </>
                  ) : (
                    item.description
                  )
                  return (
                    <div key={item.id}>
                      <SettingsRow
                        label={item.label}
                        description={description}
                        compactControl
                        control={
                          <Button
                            size="sm"
                            variant={item.variant === 'destructive' ? 'destructive' : 'outline'}
                            disabled={busyAction !== null || browserDisabled}
                            data-testid={`advanced-action-${item.id}`}
                            onClick={() => {
                              if (item.confirmTitle) setPendingConfirm(item)
                              else void runDesktopAction(item.id)
                            }}
                          >
                            {buttonLabel}
                          </Button>
                        }
                      />
                      {item.id === 'mostra_registri' && (
                        <LogDebugRows disabled={busyAction !== null} onNotice={setNotice} onError={setError} />
                      )}
                      {item.id === 'diagnostica' && diagnostics && (
                        <div className="px-4 pb-3" data-testid="diagnostics-summary">
                          <Alert
                            tone={diagnostics.status === 'fail' ? 'danger' : diagnostics.status === 'warn' ? 'warning' : 'neutral'}
                            className="flex flex-col gap-1.5 text-sm"
                          >
                            <p className="font-medium">{diagnostics.riassunto}</p>
                            {diagnostics.controlli.some((c) => c.status !== 'ok') && (
                              <ul className="list-disc space-y-1 pl-5 text-xs">
                                {diagnostics.controlli
                                  .filter((c) => c.status !== 'ok')
                                  .map((c) => (
                                    <li key={c.name}>
                                      <strong>{c.name}:</strong> {c.message}
                                      {c.fix ? ` — ${c.fix}` : ''}
                                    </li>
                                  ))}
                              </ul>
                            )}
                          </Alert>
                        </div>
                      )}
                    </div>
                  )
                })}
                {showCopyLogsAtEnd && (
                  <LogDebugRows disabled={busyAction !== null} onNotice={setNotice} onError={setError} />
                )}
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
              if (!target) return
              if (target.id === 'scollega_dispositivi') {
                void runDisconnectOthers(
                  (busy) => setBusyAction(busy ? 'scollega_dispositivi' : null),
                  setNotice,
                  setError,
                )
              } else {
                void runDesktopAction(target.id)
              }
            }}
          >
            {pendingConfirm?.confirmBody}
          </ConfirmDialog>
          <ConfirmDialog
            open={Boolean(pendingServerConfirm)}
            title={pendingServerConfirm?.titolo ?? ''}
            confirmLabel="Continua"
            confirmDisabled={busyAction !== null}
            onCancel={() => setPendingServerConfirm(null)}
            onConfirm={() => {
              const target = pendingServerConfirm
              setPendingServerConfirm(null)
              if (target) void runConfirmedAction(target)
            }}
          >
            {pendingServerConfirm?.messaggio}
          </ConfirmDialog>
        </>
      ) : (
        <BrowserAdvancedActions onNotice={setNotice} onError={setError} />
      )}
    </div>
  )
}

function CopyLogsRow({
  disabled = false,
  onNotice,
  onError,
}: {
  disabled?: boolean
  onNotice: (message: string | null) => void
  onError: (message: string | null) => void
}) {
  const [copying, setCopying] = useState(false)

  async function handleCopy() {
    setCopying(true)
    onError(null)
    onNotice(null)
    try {
      const meta = { bytes: 0, troncato: false }
      await copyFromRequest(async () => {
        const data = await unwrap(api.GET('/api/v1/system/logs/debug'))
        meta.bytes = data.bytes
        meta.troncato = data.troncato
        return data.testo
      })
      const size = formatBytes(meta.bytes)
      onNotice(
        meta.troncato
          ? `Registri copiati (${size}, ridotti alle righe più recenti).`
          : `Registri copiati (${size}).`,
      )
    } catch (err) {
      onError(errorMessage(err))
    } finally {
      setCopying(false)
    }
  }

  return (
    <SettingsRow
      label="Copia registri"
      description="Copia negli appunti le ultime 12 ore dei registri (al massimo 1 MB), senza chiavi né token."
      compactControl
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={copying || disabled}
          data-testid="copy-logs"
          onClick={() => void handleCopy()}
        >
          {copying ? 'Copio…' : 'Copia'}
        </Button>
      }
    />
  )
}

function SaveLogsRow({
  disabled = false,
  onError,
}: {
  disabled?: boolean
  onError: (message: string | null) => void
}) {
  const [saving, setSaving] = useState(false)

  async function handleSave() {
    setSaving(true)
    onError(null)
    const url = '/api/v1/system/logs/debug/download'
    try {
      await trackFileExport((signal) => fetchExport(url, { signal }), {
        busyMessage: 'Preparo i registri…',
        doneLabel: 'Registri salvati',
        fileType: 'text/plain',
        url,
        shareTitle: 'Registri di RT',
      })
    } catch (err) {
      onError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <SettingsRow
      label="Salva registri"
      description="Salva in un file le ultime 12 ore dei registri e le informazioni di sistema, senza chiavi né token."
      compactControl
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={saving || disabled}
          data-testid="save-logs"
          onClick={() => void handleSave()}
        >
          {saving ? 'Salvo…' : 'Salva'}
        </Button>
      }
    />
  )
}

function LogDebugRows({
  disabled = false,
  onNotice,
  onError,
}: {
  disabled?: boolean
  onNotice: (message: string | null) => void
  onError: (message: string | null) => void
}) {
  return (
    <>
      <CopyLogsRow disabled={disabled} onNotice={onNotice} onError={onError} />
      <SaveLogsRow disabled={disabled} onError={onError} />
    </>
  )
}

function BrowserAdvancedActions({
  onNotice,
  onError,
}: {
  onNotice: (message: string | null) => void
  onError: (message: string | null) => void
}) {
  const onThisComputer = typeof window !== 'undefined' && isLoopback(window.location.origin)
  const lessons = useLessons()
  const readyIds = (lessons.data ?? []).filter((l) => l.phases.rewrite === 'VALID').map((l) => l.id)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [importJobId, setImportJobId] = useState<string | null>(null)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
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
            <>
              <RecentExportsButton />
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
            </>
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
        <LogDebugRows onNotice={onNotice} onError={onError} />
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

      {onThisComputer && (
        <SettingsGroup title="Accesso">
          <SettingsRow
            label="Scollega gli altri dispositivi"
            description="Disconnette telefoni e browser collegati senza cambiare il token."
            compactControl
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={disconnecting}
                data-testid="advanced-action-scollega_dispositivi"
                onClick={() => setConfirmDisconnect(true)}
              >
                {disconnecting ? 'Attendi…' : 'Scollega'}
              </Button>
            }
          />
        </SettingsGroup>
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
        open={confirmDisconnect}
        title="Scollegare gli altri dispositivi?"
        confirmLabel="Scollega"
        confirmDisabled={disconnecting}
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => {
          setConfirmDisconnect(false)
          void runDisconnectOthers(setDisconnecting, onNotice, onError)
        }}
      >
        Telefoni e browser collegati dovranno inquadrare un nuovo QR.
      </ConfirmDialog>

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
