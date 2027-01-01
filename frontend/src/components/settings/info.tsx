import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, errorMessage, unwrap, type Schemas } from '@/api/client'
import { useSettings, useSystemInfo } from '@/api/settings'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/dialog'
import { formatBytes } from '@/lib/jobs'
import { SettingsDisclosure, SettingsGroup } from './ui'
import { UpdateSection } from './update'

/** Scheda Info: versione e canale di aggiornamento (come 'rt -v'; il canale si cambia con
 * 'rt -u --beta' / '--stable'), cartelle e runtime. Utile da copiare in una segnalazione. */
export function InfoSection() {
  const info = useSystemInfo()
  // Database e media del processo: di solito la cartella dati, ma con una lessons_root 3.x è un'altra.
  const inUse = useSettings().data?.data_dir
  return (
    <>
      <SettingsGroup
        id="info"
        title="Info"
        description="Versione di RT, canale di aggiornamento e cartelle in uso: utili da allegare a una segnalazione."
      >
        {info.isPending && <p className="px-4 py-3 text-body text-muted-foreground">Carico le informazioni…</p>}
        {info.isError && (
          <div className="px-4 py-3">
            <Alert tone="danger">{errorMessage(info.error)}</Alert>
          </div>
        )}
        {info.data && (
          <dl className="divide-y divide-border/60 text-body" data-testid="system-info">
            <InfoRow label="Versione">
              <span className="inline-flex items-center gap-2">
                <span className="font-semibold tabular-nums">{info.data.version}</span>
                {info.data.prerelease && <Badge tone="warning">Beta</Badge>}
              </span>
            </InfoRow>
            {info.data.build && (
              <InfoRow label="Build">
                <span className="tabular-nums">{info.data.build}</span>
              </InfoRow>
            )}
            <InfoRow label="Canale di aggiornamento">
              {info.data.update_channel === 'beta' ? 'Beta (anche le versioni di prova)' : 'Stabile'}
            </InfoRow>
            <InfoRow label="Cartella dati"><Path value={info.data.data_dir} /></InfoRow>
            {inUse && inUse !== info.data.data_dir && <InfoRow label="Database e media in uso"><Path value={inUse} /></InfoRow>}
            <InfoRow label="Configurazione"><Path value={info.data.config_dir} /></InfoRow>
            <InfoRow label="Installazione"><Path value={info.data.install_dir} /></InfoRow>
            <InfoRow label="Python">{info.data.python_version}</InfoRow>
            <InfoRow label="Sistema">{info.data.platform}</InfoRow>
          </dl>
        )}
      </SettingsGroup>
      <UpdateSection />
      <ChangelogSection version={info.data?.version} />
      <CacheSection />
      <RiconoscimentiSection />
    </>
  )
}

export function RiconoscimentiSection() {
  return (
    <SettingsGroup id="riconoscimenti" title="Riconoscimenti">
      <div className="px-4 py-3 text-body text-foreground">
        <p>
          La trascrizione usa{' '}
          <a
            href="https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:no-underline"
          >
            Parakeet TDT 0.6B v3
          </a>{' '}
          di NVIDIA (licenza{' '}
          <a
            href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:no-underline"
          >
            CC-BY-4.0
          </a>
          ), adattato da RT (quantizzazione int8). Su Mac usa{' '}
          <a
            href="https://github.com/moona3k/macparakeet"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:no-underline"
          >
            macparakeet
          </a>{' '}
          (GPL-3.0) e{' '}
          <a
            href="https://github.com/FluidInference/FluidAudio"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:no-underline"
          >
            FluidAudio
          </a>
          . NVIDIA non è affiliata a RT e non approva questo prodotto.
        </p>
        <p className="mt-3">
          La lavagna usa{' '}
          <a href="https://github.com/excalidraw/excalidraw" target="_blank" rel="noopener noreferrer" className="underline hover:no-underline">
            Excalidraw
          </a>{' '}
          (
          <a href="/lavagna/LICENZA-Excalidraw.txt" target="_blank" rel="noopener noreferrer" className="underline hover:no-underline">
            licenza MIT
          </a>
          ), adattata da RT.
        </p>
      </div>
    </SettingsGroup>
  )
}

const CHANGELOG_OPEN_KEY = 'rt.changelog.section.open'

/** Note distribuite con RT: nessun HTML o renderer Markdown. */
export function ChangelogSection({ version }: { version?: string }) {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(CHANGELOG_OPEN_KEY) === '1' } catch { return false }
  })
  const changelog = useQuery({ queryKey: ['system', 'changelog'], queryFn: () => unwrap(api.GET('/api/v1/system/changelog')) })
  const sections = Array.isArray(changelog.data) ? changelog.data : []
  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev
      try {
        if (next) localStorage.setItem(CHANGELOG_OPEN_KEY, '1')
        else localStorage.removeItem(CHANGELOG_OPEN_KEY)
      } catch { /* Resta utilizzabile senza memoria del browser. */ }
      return next
    })
  }
  return (
    <SettingsGroup id="novita" title="Novità" collapsible open={open} onToggle={toggleOpen}>
      {changelog.isPending && <p className="px-4 py-3 text-body text-muted-foreground">Carico le novità…</p>}
      {changelog.isError && (
        <div className="px-4 py-3">
          <Alert tone="danger">{errorMessage(changelog.error)}</Alert>
        </div>
      )}
      {changelog.isSuccess && sections.length === 0 && (
        <p className="px-4 py-3 text-body text-muted-foreground">Nessuna nota disponibile.</p>
      )}
      {sections.map(section => (
        <SettingsDisclosure
          key={`${section.version}:${version}`}
          defaultOpen={section.version === version}
          label={section.version}
          summary={section.date || undefined}
        >
          {section.groups.map((group, index) => (
            <div key={index} className={index > 0 ? 'mt-3' : undefined}>
              <h4 className="text-meta font-medium text-muted-foreground">{group.title}</h4>
              <ul className="mt-1 space-y-1 text-body">
                {group.items.map(item => (
                  <ChangelogItem key={JSON.stringify([section.version, item])} version={section.version} text={item} />
                ))}
              </ul>
            </div>
          ))}
        </SettingsDisclosure>
      ))}
    </SettingsGroup>
  )
}

function ChangelogItem({ version, text }: { version: string; text: string }) {
  const storageKey = `rt.changelog.checked:${JSON.stringify([version, text])}`
  const [checked, setChecked] = useState(() => {
    try { return localStorage.getItem(storageKey) === '1' } catch { return false }
  })
  return (
    <li>
      <label className="flex cursor-pointer items-start gap-2">
        <Checkbox
          label={text.replace(/\*\*/g, '')}
          checked={checked}
          className="mt-1"
          onChange={value => {
            setChecked(value)
            try {
              if (value) localStorage.setItem(storageKey, '1')
              else localStorage.removeItem(storageKey)
            } catch { /* La casella resta utilizzabile senza memoria del browser. */ }
          }}
        />
        <span className={checked ? 'text-muted-foreground line-through' : undefined}>
          {text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}
        </span>
      </label>
    </li>
  )
}

const cacheKey = ['system', 'cache'] as const
const compactAudioPreviewKey = ['system', 'compact-audio', 'preview'] as const
const cacheSize = (bytes: number) => bytes === 0 ? '0 B' : formatBytes(bytes)

function compactSummaryParts(data: Schemas['CompactAudioPreview']): string[] {
  const parts: string[] = []
  if (data.file_convertibili > 0) parts.push(`${data.file_convertibili} file da convertire`)
  if (data.file_orfani > 0) parts.push(`${data.file_orfani} orfani`)
  if (data.file_grezzi > 0) parts.push(`${data.file_grezzi} registrazioni grezze già unite, ${cacheSize(data.bytes_grezzi)}`)
  if (data.immagini_png > 0) parts.push(`${data.immagini_png} immagini PNG, ${cacheSize(data.bytes_immagini_png)}`)
  return parts
}

export function CacheSection() {
  const client = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const [confirmCompact, setConfirmCompact] = useState(false)
  const cache = useQuery({ queryKey: cacheKey, queryFn: () => unwrap(api.GET('/api/v1/system/cache')) })
  const compactPreview = useQuery({
    queryKey: compactAudioPreviewKey,
    queryFn: () => unwrap(api.GET('/api/v1/system/compact-audio/preview')),
  })
  const clear = useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/v1/system/cache')),
    onSuccess: async () => {
      setConfirm(false)
      await client.invalidateQueries({ queryKey: cacheKey })
    },
  })
  const compact = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/system/compact-audio')),
    onSuccess: async () => {
      setConfirmCompact(false)
      await client.invalidateQueries({ queryKey: compactAudioPreviewKey })
    },
  })
  const liberabili = compactPreview.data?.spazio_stimato_liberato ?? 0
  const compactParts = compactPreview.data ? compactSummaryParts(compactPreview.data) : []
  const hasCompactable = liberabili > 0 || compactParts.length > 0

  return (
    <SettingsGroup id="cache" title="Spazio e cache" description="La cache si rigenera da sola quando serve.">
      {cache.isPending && <p className="px-4 py-3 text-body text-muted-foreground">Calcolo lo spazio…</p>}
      {cache.isError && (
        <div className="px-4 py-3">
          <Alert tone="danger">{errorMessage(cache.error)}</Alert>
        </div>
      )}
      {cache.data && (
        <dl className="divide-y divide-border/60 text-body">
          <InfoRow label="Audio">{cacheSize(cache.data.audio.bytes)} · {cache.data.audio.entries} file</InfoRow>
          <InfoRow label="Forme d’onda">{cacheSize(cache.data.waveform.bytes)} · {cache.data.waveform.entries} file</InfoRow>
          <InfoRow label="Totale"><span className="font-semibold tabular-nums">{cacheSize(cache.data.total.bytes)}</span></InfoRow>
          {compactPreview.data && (
            <InfoRow label="Audio e immagini">
              {hasCompactable ? (
                <span>
                  ~{cacheSize(liberabili)} liberabili
                  {compactParts.length > 0 && (
                    <span className="ml-2 text-meta text-muted-foreground">
                      ({compactParts.join(', ')})
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-muted-foreground">Tutti gli audio sono già compressi</span>
              )}
            </InfoRow>
          )}
        </dl>
      )}
      <div className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={!cache.data?.total.entries || clear.isPending}
            onClick={() => { clear.reset(); setConfirm(true) }}>Svuota la cache</Button>
          <Button variant="outline" disabled={!hasCompactable || compact.isPending}
            onClick={() => { compact.reset(); setConfirmCompact(true) }}>Alleggerisci l’audio delle lezioni</Button>
        </div>
        {clear.isSuccess && <p role="status" className="text-meta text-success">Liberati {cacheSize(clear.data.total.bytes)}.</p>}
        {compact.isSuccess && <p role="status" className="text-meta text-success">Operazione avviata: controlla l’avanzamento nei Job.</p>}
      </div>
      <ConfirmDialog open={confirm} title="Svuota la cache" confirmLabel="Svuota"
        confirmDisabled={clear.isPending} onCancel={() => setConfirm(false)} onConfirm={() => clear.mutate()}>
        <p>Svuotare la cache{cache.data ? ` (${cacheSize(cache.data.total.bytes)})` : ''}?</p>
        {clear.isError && <Alert tone="danger" className="mt-3">{errorMessage(clear.error)}</Alert>}
      </ConfirmDialog>
      <ConfirmDialog open={confirmCompact} title="Alleggerisci l’audio delle lezioni" confirmLabel="Alleggerisci"
        confirmDisabled={compact.isPending} onCancel={() => setConfirmCompact(false)} onConfirm={() => compact.mutate()}>
        <p>
          Convertire in AAC (.m4a) i file WAV e FLAC delle fonti, convertire le immagini PNG in WebP e rimuovere gli audio uniti o grezzi non più utilizzati? Gli originali WAV e FLAC vengono cancellati.
          {liberabili > 0 && <> Si stima di liberare circa <strong>{cacheSize(liberabili)}</strong>.</>}
        </p>
        {compact.isError && <Alert tone="danger" className="mt-3">{errorMessage(compact.error)}</Alert>}
      </ConfirmDialog>
    </SettingsGroup>
  )
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-setting={label} className="grid grid-cols-1 gap-x-6 gap-y-1 px-4 py-2.5 sm:grid-cols-[12rem_1fr]">
      <dt className="text-meta font-medium text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

function Path({ value }: { value: string }) {
  return <code className="break-all text-meta">{value}</code>
}
