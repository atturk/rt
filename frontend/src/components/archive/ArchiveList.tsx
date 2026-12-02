import { Archive, FileAudio, FileText, Image as ImageIcon, Layers } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { compressPages, thumbUrl, type ArchiveRow } from '@/api/archive'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/jobs'
import { cn } from '@/lib/utils'
import {
  color,
  displayName,
  formatLongDayMonth,
  formatShortDate,
  plural,
  type ArchiveGroup,
} from './grouping'

const fallbackIcons = { slide: Layers, testo: FileText, audio: FileAudio, immagine: ImageIcon }

export function ArchiveListSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carico l'archivio" role="status" className="space-y-2">
      {[70, 50, 65, 45, 60, 55].map((w, i) => (
        <div key={i} className="flex min-h-14 items-center gap-3 rounded-lg p-2">
          <div className="rt-shimmer h-12 w-16 shrink-0 rounded" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="rt-shimmer h-4 rounded" style={{ width: `${w}%` }} />
            <div className="rt-shimmer h-3 w-1/3 rounded" />
          </div>
        </div>
      ))}
    </div>
  )
}

function CoverThumb({
  sha,
  version,
  tipo,
  className,
}: {
  sha: string
  version: number
  tipo: string
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  if (tipo === 'audio' || failed) {
    const Icon = fallbackIcons[tipo as keyof typeof fallbackIcons] ?? FileText
    return (
      <div
        className={cn(
          'flex h-12 w-16 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground',
          className,
        )}
      >
        <Icon className="size-5" aria-hidden />
      </div>
    )
  }
  return (
    <img
      src={thumbUrl(sha, 1, version)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn('max-h-12 w-16 shrink-0 rounded bg-muted object-cover', className)}
    />
  )
}

function fileMetaText(file: ArchiveRow): string {
  if (file.tipo === 'audio') {
    return `${Math.round((file.durata_s ?? 0) / 60)} min`
  }
  return `${plural(file.pagine_totali ?? 0, 'pagina', 'pagine')} · ${formatBytes(file.dimensione)}`
}

export function ArchiveList({
  groups,
  continueFiles,
  selectedFileSha,
  selectedClusterId,
  onSelectFile,
  onSelectCluster,
  onContinue,
}: {
  groups: ArchiveGroup[]
  continueFiles: ArchiveRow[]
  selectedFileSha?: string
  selectedClusterId: string | null
  onSelectFile: (sha: string) => void
  onSelectCluster: (clusterId: string) => void
  onContinue: (sha: string) => void
}) {
  return (
    <div className="flex flex-col gap-5">
      {continueFiles.length > 0 && (
        <section aria-label="Da continuare" className="flex flex-col gap-2">
          <h2 className="text-[13px] font-medium text-muted-foreground">Da continuare</h2>
          {continueFiles.map((file) => {
            const usedPages = [...new Set(file.lezioni.flatMap((l) => l.pagine ?? []))]
            const nextPage = file.da_continuare?.split('–')[0] ?? ''
            const total = file.pagine_totali ?? 0
            const pct = total > 0 ? Math.min(100, Math.round((usedPages.length / total) * 100)) : 0
            const progressText =
              usedPages.length > 0 && total > 0
                ? `Usate pag. ${compressPages(usedPages)} di ${total} · prossima: ${nextPage}`
                : `Prossima: pag. ${file.da_continuare}`
            return (
              <div
                key={file.impronta}
                className="flex items-center gap-3 rounded-lg border border-warning/40 bg-warning-soft p-3"
              >
                <CoverThumb sha={file.impronta} version={file.versione} tipo={file.tipo} />
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{file.nome}</span>
                  <span className="block truncate text-meta text-muted-foreground">{progressText}</span>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-warning/20">
                    <div className="h-full rounded-full bg-warning" style={{ width: `${pct}%` }} />
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={() => onContinue(file.impronta)}>
                  Continua
                </Button>
              </div>
            )
          })}
        </section>
      )}

      {groups.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-12 text-muted-foreground">
          <Archive className="size-8" />
          <span>Nessun file</span>
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.id} className="flex flex-col gap-1">
            {group.kind !== 'flat' && (
              <div className="mb-1 flex items-center gap-2 text-[13px] text-muted-foreground">
                {group.kind === 'lesson' ? (
                  <>
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: color(group.lessonId) }}
                    />
                    {group.date && <span className="shrink-0">{formatShortDate(group.date)} ·</span>}
                    {group.lessonId != null ? (
                      <Link
                        to={`/lezioni/${group.lessonId}`}
                        className="truncate font-medium text-foreground hover:underline"
                      >
                        {group.title}
                      </Link>
                    ) : (
                      <span className="truncate font-medium text-foreground">{group.title}</span>
                    )}
                  </>
                ) : (
                  <span className="truncate font-medium">{group.title}</span>
                )}
                <span className="ml-auto shrink-0">{plural(group.fileCount, 'file', 'file')}</span>
              </div>
            )}

            {group.items.map((item) => {
              if (item.kind === 'photos') {
                const countLabel = plural(item.files.length, 'foto', 'foto')
                const shortDate = formatShortDate(item.date)
                const longDate = formatLongDayMonth(item.date)
                const active = selectedClusterId === item.id
                const preview = item.files.slice(0, 6)
                const extra = item.files.length - preview.length
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-lg p-2 transition-colors',
                      active ? 'bg-muted' : 'hover:bg-muted/60',
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      aria-label={longDate ? `${countLabel}, ${longDate}` : countLabel}
                      onClick={() => onSelectCluster(item.id)}
                      className="flex w-full cursor-pointer items-center gap-3 text-left"
                    >
                      <CoverThumb
                        sha={item.files[0].impronta}
                        version={item.files[0].versione}
                        tipo="immagine"
                      />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">{countLabel}</span>
                        <span className="block truncate text-meta text-muted-foreground">
                          {countLabel}
                          {shortDate ? ` · aggiunte il ${shortDate}` : ''}
                        </span>
                      </div>
                      {group.kind === 'unassigned' && item.isNew && (
                        <Badge tone="success">Nuovo</Badge>
                      )}
                    </button>
                    <div aria-hidden="true" className="mt-2 flex items-center gap-1.5 pl-[76px]">
                      {preview.map((photo) => (
                        <img
                          key={photo.impronta}
                          src={thumbUrl(photo.impronta, 1, photo.versione)}
                          alt=""
                          loading="lazy"
                          onClick={() => onSelectFile(photo.impronta)}
                          className="size-10 cursor-pointer rounded bg-muted object-cover hover:opacity-85"
                        />
                      ))}
                      {extra > 0 && (
                        <span
                          onClick={() => onSelectCluster(item.id)}
                          className="flex size-10 cursor-pointer items-center justify-center rounded bg-muted text-meta font-medium text-muted-foreground"
                        >
                          +{extra}
                        </span>
                      )}
                    </div>
                  </div>
                )
              }

              const { file } = item
              const shownName = file.tipo === 'immagine' ? displayName(file.nome) : file.nome
              const active = !selectedClusterId && selectedFileSha === file.impronta
              let rightBadge: React.ReactNode = null
              if (group.kind === 'unassigned' && item.isNew) {
                rightBadge = <Badge tone="success">Nuovo</Badge>
              } else if (group.kind === 'lesson') {
                if (item.otherLessonsCount > 0) {
                  rightBadge = (
                    <span className="shrink-0 text-meta text-muted-foreground">
                      anche in {item.otherLessonsCount}{' '}
                      {item.otherLessonsCount === 1 ? 'altra' : 'altre'}
                    </span>
                  )
                } else if (item.usedPages && item.usedPages.length > 0) {
                  rightBadge = (
                    <span className="shrink-0 text-meta text-muted-foreground">
                      pag. {compressPages(item.usedPages)}
                    </span>
                  )
                } else if (file.tipo !== 'audio') {
                  rightBadge = (
                    <span className="shrink-0 text-meta text-muted-foreground">tutte</span>
                  )
                }
              }

              return (
                <button
                  key={file.impronta}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectFile(file.impronta)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-muted',
                    active && 'bg-muted',
                  )}
                >
                  <CoverThumb sha={file.impronta} version={file.versione} tipo={file.tipo} />
                  <div className="min-w-0 flex-1">
                    <span
                      className="block truncate text-body font-medium"
                      title={shownName !== file.nome ? file.nome : undefined}
                    >
                      {shownName}
                    </span>
                    <span className="block truncate text-meta text-muted-foreground">
                      {fileMetaText(file)}
                    </span>
                  </div>
                  {rightBadge}
                </button>
              )
            })}
          </section>
        ))
      )}
    </div>
  )
}
