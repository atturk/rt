import { useState } from 'react'

import { errorMessage } from '@/api/client'
import {
  useCancelComponent,
  useComponents,
  useDeleteComponent,
  useDownloadComponent,
  type ComponentStatus,
} from '@/api/components'
import { useConverters } from '@/api/converters'
import { useSettings } from '@/api/settings'
import { ProgressBar } from '@/components/jobs/JobParts'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { formatBytes } from '@/lib/jobs'
import { SettingsGroup, SettingsRow } from './ui'
import { isComponentMissing } from './useComponentNotice'

const STATE_BADGE: Record<ComponentStatus['state'], { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }> = {
  not_downloaded: { label: 'Non scaricato', tone: 'neutral' },
  downloading: { label: 'In download', tone: 'neutral' },
  paused: { label: 'In pausa', tone: 'warning' },
  ready: { label: 'Pronto', tone: 'success' },
  error: { label: 'Errore', tone: 'danger' },
}

type PptxInfo = NonNullable<ReturnType<typeof useConverters>['data']>['pptx']

function shortSlideAppName(name: string): string {
  if (name === 'Microsoft PowerPoint') return 'PowerPoint'
  return name
}

function badgeForComponent(
  c: ComponentStatus,
  pptx?: PptxInfo,
): { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' } {
  if (c.id === 'libreoffice') {
    if (c.state === 'ready') {
      return { label: 'In uso: LibreOffice', tone: 'success' }
    }
    if (c.state === 'not_downloaded') {
      const app = c.system_app ? shortSlideAppName(c.system_app) : pptx?.methods?.[0] ? shortSlideAppName(pptx.methods[0]) : null
      if (app) {
        return { label: `In uso: ${app}`, tone: 'success' }
      }
      if (pptx?.quicklook_available) {
        return { label: 'Quick Look (qualità ridotta)', tone: 'warning' }
      }
      return { label: 'Non scaricato', tone: 'neutral' }
    }
    return STATE_BADGE[c.state]
  }
  if (c.state === 'not_downloaded' && c.id === 'browser' && c.system_browser) {
    return { label: `In uso: ${c.system_browser}`, tone: 'success' }
  }
  return STATE_BADGE[c.state]
}

export function ComponentStatusBadge({ component, pptx }: { component: ComponentStatus; pptx?: PptxInfo }) {
  const badge = badgeForComponent(component, pptx)
  return <Badge tone={badge.tone} data-testid={`component-badge-${component.id}`}>{badge.label}</Badge>
}

const PRESENTATIONS_DESCRIPTION =
  'Serve per convertire le presentazioni PowerPoint (.pptx) in PDF, così RT vede le slide come immagini. Senza convertitore RT legge solo il testo.'

function formatComponentBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',')} GB`
  }
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))} MB`
  }
  return formatBytes(bytes)
}

function sizeSummary(c: ComponentStatus): string {
  if (c.state === 'ready') {
    if (c.id === 'libreoffice' && c.download_bytes != null && c.disk_bytes != null) {
      return `Scaricati ${formatComponentBytes(c.download_bytes)} · ${formatComponentBytes(c.disk_bytes)} su disco`
    }
    return formatBytes(c.downloaded_bytes || c.approx_bytes)
  }
  if ((c.state === 'downloading' || c.state === 'paused') && c.downloaded_bytes > 0) {
    const total = c.total_bytes || c.approx_bytes
    return `${formatBytes(c.downloaded_bytes)} di ${formatBytes(total)}`
  }
  return `~${formatBytes(c.approx_bytes)}`
}

export function ComponentProgressDetails({ component }: { component: ComponentStatus & { error_detail?: string | null } }) {
  const showBar = component.state === 'downloading' || component.state === 'paused'
  const [showDetail, setShowDetail] = useState(false)
  const detailText = component.error_detail
  return (
    <div className="flex flex-col gap-1.5" data-testid={`component-progress-${component.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
        <span>{component.detail}</span>
        <span>·</span>
        <span className="tabular-nums">{sizeSummary(component)}</span>
        {showBar && component.percent != null && (
          <>
            <span>·</span>
            <span className="font-medium text-foreground tabular-nums">{component.percent}%</span>
          </>
        )}
        {component.state === 'downloading' && component.eta_label && (
          <>
            <span>·</span>
            <span>{component.eta_label}</span>
          </>
        )}
      </div>
      {showBar && (
        <ProgressBar
          value={component.percent ?? null}
          label={component.name}
          className="h-1.5"
        />
      )}
      {component.state === 'error' && component.error && (
        <div className="flex flex-col gap-1" role="alert">
          <div className="flex flex-wrap items-center gap-2 text-meta text-danger">
            <span>{component.error}</span>
            {detailText && (
              <button
                type="button"
                onClick={() => setShowDetail((v) => !v)}
                className="font-medium text-link hover:underline cursor-pointer"
              >
                {showDetail ? 'Nascondi dettagli' : 'Dettagli'}
              </button>
            )}
          </div>
          {showDetail && detailText && (
            <code className="block whitespace-pre-wrap break-all rounded bg-muted/60 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
              {detailText}
            </code>
          )}
        </div>
      )}
      {!component.available && component.unavailable_reason && (
        <p className="text-meta text-muted-foreground">{component.unavailable_reason}</p>
      )}
    </div>
  )
}

export function ComponentActions({
  component,
  allowDelete = true,
  onlyDelete = false,
  onConfirmDelete,
}: {
  component: ComponentStatus
  allowDelete?: boolean
  onlyDelete?: boolean
  onConfirmDelete?: (component: ComponentStatus) => void
}) {
  const download = useDownloadComponent()
  const cancel = useCancelComponent()
  const busy = download.isPending || cancel.isPending

  if (onlyDelete) {
    const canDelete =
      Boolean(allowDelete && onConfirmDelete) &&
      (component.state === 'ready' ||
        component.state === 'paused' ||
        component.state === 'error' ||
        component.downloaded_bytes > 0)
    if (!canDelete) return null
    return (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onConfirmDelete!(component)}
        >
          Elimina
        </Button>
      </div>
    )
  }

  if (!component.available) {
    return null
  }

  const failure = download.error ?? cancel.error
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {failure && (
        <span className="text-meta text-danger" role="alert">
          {errorMessage(failure)}
        </span>
      )}
      {component.state === 'not_downloaded' && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => download.mutate(component.id)}
        >
          Scarica
        </Button>
      )}
      {component.state === 'downloading' && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => cancel.mutate(component.id)}
        >
          Pausa
        </Button>
      )}
      {component.state === 'paused' && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => download.mutate(component.id)}
          >
            Riprendi
          </Button>
          {allowDelete && onConfirmDelete && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onConfirmDelete(component)}
            >
              Elimina
            </Button>
          )}
        </>
      )}
      {component.state === 'error' && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => download.mutate(component.id)}
          >
            Riprova
          </Button>
          {allowDelete && component.downloaded_bytes > 0 && onConfirmDelete && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onConfirmDelete(component)}
            >
              Elimina
            </Button>
          )}
        </>
      )}
      {component.state === 'ready' && allowDelete && onConfirmDelete && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onConfirmDelete(component)}
        >
          Elimina
        </Button>
      )}
    </div>
  )
}

export function ComponentsSection() {
  const components = useComponents()
  const converters = useConverters()
  const settings = useSettings()
  const remove = useDeleteComponent()
  const [confirmDelete, setConfirmDelete] = useState<ComponentStatus | null>(null)

  const pptx = converters.data?.pptx
  const rawItems = Array.isArray(components.data) ? components.data : []
  const stt = settings.data?.transcription
  const isMacPrimary =
    stt?.effective_engine === 'macparakeet' ||
    (stt?.effective_engine !== 'parakeet' && Boolean(stt?.macparakeet_available)) ||
    (!stt && rawItems.some((x) => x.id === 'macparakeet' && x.required))
  const isUnusedOther = (c: ComponentStatus) =>
    (c.id === 'macparakeet' && !isMacPrimary) || (c.id === 'transcription' && isMacPrimary)
  const items = rawItems.filter((c) => (isUnusedOther(c) ? c.state !== 'not_downloaded' : true))

  return (
    <SettingsGroup
      id="componenti"
      className="scroll-mt-24"
      title="Componenti di RT"
      description="Componenti locali usati da RT per trascrivere l'audio, catturare visualizzazioni e convertire le slide."
    >
      {components.isPending && <p className="px-4 py-3 text-body text-muted-foreground">Controllo i componenti…</p>}
      {components.isError && (
        <div className="px-4 py-3">
          <Alert tone="danger">{errorMessage(components.error)}</Alert>
        </div>
      )}
      {items.map((c) => {
        const unused = isUnusedOther(c)
        const showDot = !unused && isComponentMissing(c)
        const isLibreOffice = c.id === 'libreoffice'
        const desc = isLibreOffice
          ? PRESENTATIONS_DESCRIPTION
          : unused && !c.description.toLowerCase().includes('non più usato')
            ? `${c.description} · non più usato`
            : c.description
        const keynoteHint = isLibreOffice && c.description.includes('Keynote non risponde') ? c.description : null
        return (
          <SettingsRow
            key={c.id}
            testId={`component-row-${c.id}`}
            infoLabel={c.name}
            label={
              <span className="inline-flex items-center gap-2">
                <span>{c.name}</span>
                {showDot && (
                  <span
                    role="img"
                    aria-label={`${c.name} da scaricare`}
                    data-testid={`component-row-dot-${c.id}`}
                    className="inline-block size-2.5 shrink-0 rounded-full bg-success"
                  />
                )}
              </span>
            }
            description={
              <span className="flex flex-col gap-1">
                <span>{desc}</span>
                {keynoteHint && <span className="text-warning">{keynoteHint}</span>}
                <ComponentProgressDetails component={c} />
              </span>
            }
            control={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <ComponentStatusBadge component={c} pptx={pptx} />
                <ComponentActions component={c} onlyDelete={unused} onConfirmDelete={setConfirmDelete} />
              </div>
            }
          />
        )
      })}
      <ConfirmDialog
        open={confirmDelete !== null}
        title={`Eliminare ${confirmDelete?.name ?? 'questo componente'}?`}
        confirmLabel="Elimina"
        confirmDisabled={remove.isPending}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (!confirmDelete) return
          remove.mutate(confirmDelete.id, { onSettled: () => setConfirmDelete(null) })
        }}
      >
        <p>I file scaricati verranno rimossi dal disco. Potrai riscaricarli in qualsiasi momento da questa pagina.</p>
        {remove.isError && <Alert tone="danger" className="mt-3">{errorMessage(remove.error)}</Alert>}
      </ConfirmDialog>
    </SettingsGroup>
  )
}
