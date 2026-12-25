import { ArrowDown, ArrowUp, ShieldCheck, Play, RotateCw, ListRestart } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, unwrap, errorMessage } from '@/api/client'
import { useJobs, invalidateAfterJob } from '@/api/jobs'
import { isActiveJob } from '@/api/hooks'
import { Tooltip } from '@/components/ui/tooltip'
import { Alert } from '@/components/ui/alert'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { formatCost, lessonTitle, type Lesson } from '@/lib/format'
import { formatDuration, selectionDetails, shortDate, sortSelection, type SelectionSort } from '@/lib/lessonsPage'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { cn } from '@/lib/utils'
import { useStudySummary } from '@/api/studySummary'
import { StudyActions, StudyOverview } from './StudyOverview'

const COLUMNS: { key: SelectionSort; label: string }[] = [
  { key: 'lezione', label: 'Lezione' }, { key: 'audio', label: 'Audio' },
  { key: 'domande', label: 'Domande' }, { key: 'costo', label: 'Costo' },
]

/** Pulsante con icona e, dove c'è spazio, la scritta accanto (le azioni restano con tooltip). */
function ActionButton({ icon: Icon, label, hint, unavailable, pressed, onClick }: {
  icon: LucideIcon; label: string; hint?: string; unavailable?: string | null; pressed?: boolean; onClick: () => void
}) {
  return <Tooltip content={unavailable ? `${label}: ${unavailable}` : hint ? `${label}: ${hint}` : label} describe={!!(unavailable || hint)}>
    {trigger => <button type="button" {...trigger} aria-pressed={pressed} aria-disabled={unavailable ? true : undefined}
      onClick={() => { if (!unavailable) onClick() }}
      className={cn('flex min-h-11 items-center gap-2 rounded-lg border px-3 text-left text-body hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
        pressed && 'border-success bg-success-soft text-success', unavailable && 'cursor-not-allowed opacity-50')}>
      <Icon className="size-4 shrink-0" aria-hidden /><span className="min-w-0 truncate">{label}</span>
    </button>}
  </Tooltip>
}

export function SelectionDetails({ lessons, open, onClose }: { lessons: Lesson[]; open: boolean; onClose: () => void }) {
  const [sort, setSort] = useState<{ key: SelectionSort; direction: 'asc' | 'desc' }>({ key: 'costo', direction: 'desc' })
  const [withReview, setWithReview] = useState(false)
  const [confirm, setConfirm] = useState<'force' | 'reingest' | null>(null)
  const [tab, setTab] = useState<'studio' | 'lavorazione'>('studio')
  const summary = useStudySummary(lessons.map(lesson => lesson.id), open)
  const running = useJobs({ state: 'running', limit: 500 })
  const queued = useJobs({ state: 'queued', limit: 500 })
  const waiting = useJobs({ state: 'waiting_for_decision', limit: 500 })
  const activeJobs = [...running.data ?? [], ...queued.data ?? [], ...waiting.data ?? []]
  const client = useQueryClient()
  const batch = useMutation({
    mutationFn: (mode: 'run' | 'force' | 'reingest') => unwrap(api.POST('/api/v1/lessons/batch/pipeline', {
      body: { lesson_ids: lessons.map(lesson => lesson.id), mode, with_review: withReview },
    })),
    onSuccess: () => invalidateAfterJob(client),
  })
  const busy = lessons.length > 0 && lessons.every(lesson => activeJobs.some(job => job.lesson_id === lesson.id && job.type !== 'documents' && isActiveJob(job.state)))
  const unavailable = busy || batch.isPending ? 'Lavorazione in corso' : null
  const actions = <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
    <StudyActions lessons={lessons} summary={summary.data} />
  </div>
  const pipelineActions = <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1" data-testid="selection-pipeline-actions">
    <ActionButton label="Includi la Verifica" icon={ShieldCheck} pressed={withReview}
      unavailable={unavailable} onClick={() => setWithReview(!withReview)} />
    <ActionButton label="Fai le fasi mancanti" hint="Solo le fasi da fare" icon={Play}
      unavailable={unavailable} onClick={() => batch.mutate('run')} />
    <ActionButton label="Riesegui tutte le fasi" hint="Anche quelle già fatte" icon={RotateCw}
      unavailable={unavailable} onClick={() => setConfirm('force')} />
    <ActionButton label="Riesegui tutto da capo" hint="Anche trascrizione e lettura dei documenti" icon={ListRestart}
      unavailable={unavailable} onClick={() => setConfirm('reingest')} />
  </div>
  const totals = selectionDetails(lessons)
  const cards = [
    { label: 'Audio', value: formatDuration(totals.duration), note: totals.firstDate ? `dal ${shortDate(totals.firstDate)} al ${shortDate(totals.lastDate!)}` : '—' },
    { label: 'Costo', value: formatCost(totals.cost), note: totals.costPerHour == null ? '—' : `${formatCost(totals.costPerHour)} per ora di audio` },
    { label: 'Stato', value: `${totals.ready} pronte`, note: [totals.toVerify > 0 && `${totals.toVerify} da verificare`, totals.errors > 0 && `${totals.errors} con errore`].filter(Boolean).join(' · ') || '—' },
  ]
  return <Modal open={open} onClose={onClose} title={lessons.length === 1 ? '1 lezione selezionata' : `${lessons.length} lezioni selezionate`}
    actions={actions} className="w-[min(720px,calc(100vw-32px))]" testId="selection-details">
    <SlideToggle label="Sezione" value={tab} onChange={value => setTab(value)} className="mt-4" testId="selection-details-tab"
      options={[{ value: 'studio', label: 'Studio' }, { value: 'lavorazione', label: 'Lavorazione e costi' }]} />
    {tab === 'studio' ? <div className="mt-4"><StudyOverview lessons={lessons} /></div> : <div className="mt-4 flex flex-col gap-4" data-testid="selection-processing">
      {batch.data && <Tooltip content={batch.data.skipped.map(item => `${item.lesson_id}: ${item.motivo}`).join(' · ') || 'Lavorazioni avviate'}>
        {trigger => <p {...trigger} role="status" tabIndex={0} className="text-meta">
          {batch.data.queued.length} avviate{batch.data.skipped.length > 0 ? ` · ${batch.data.skipped.length} ${batch.data.skipped.length === 1 ? 'saltata' : 'saltate'}` : ''}
        </p>}
      </Tooltip>}
      {batch.isError && <Alert tone="danger">{errorMessage(batch.error)}</Alert>}
      <div className="grid grid-cols-3 gap-2.5 max-sm:grid-cols-1">
        {cards.map(card => <div key={card.label} className="min-w-0 rounded-lg bg-muted/60 p-3">
          <div className="text-meta text-muted-foreground">{card.label}</div>
          <div className="mt-0.5 text-[20px] font-semibold leading-tight tabular-nums">{card.value}</div>
          <div className="mt-0.5 text-meta text-muted-foreground [overflow-wrap:anywhere]">{card.note}</div>
        </div>)}
      </div>
      {pipelineActions}
      <div className="overflow-x-auto">
        <table className="w-full text-meta tabular-nums">
          <thead><tr>{COLUMNS.map(column => <th key={column.key} scope="col"
            aria-sort={sort.key === column.key ? sort.direction === 'asc' ? 'ascending' : 'descending' : 'none'}
            className={column.key === 'lezione' ? 'text-left' : 'text-right'}>
            <Button variant="ghost" size="sm" className="h-8 gap-1 px-1 text-meta" onClick={() => setSort({ key: column.key,
              direction: sort.key === column.key ? sort.direction === 'asc' ? 'desc' : 'asc' : column.key === 'lezione' ? 'asc' : 'desc' })}>
              {column.label}{sort.key === column.key && (sort.direction === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
            </Button>
          </th>)}</tr></thead>
          <tbody>{sortSelection(lessons, sort.key, sort.direction).map(lesson => <tr key={lesson.id} className="border-t">
            <td className="min-w-48 py-2 pr-3">{lessonTitle(lesson)}</td>
            <td className="whitespace-nowrap px-2 text-right">{formatDuration(lesson.duration_seconds)}</td>
            <td className="px-2 text-right">{lesson.recall_questions ?? '—'}</td>
            <td className="whitespace-nowrap pl-2 text-right">{formatCost(lesson.cost_usd)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="grid gap-2 text-meta text-muted-foreground">
        <div><strong className="font-semibold text-foreground">Materie</strong> {totals.subjects.map(group => `${group.name} ${group.count}`).join(' · ') || '—'}</div>
        <div><strong className="font-semibold text-foreground">Docenti</strong> {totals.teachers.map(group => `${group.name} ${group.count}`).join(' · ') || '—'}</div>
      </div>
    </div>}
    <ConfirmDialog open={confirm !== null}
      title={confirm === 'reingest' ? `Rieseguire da capo ${lessons.length} lezioni?` : `Rifare tutte le fasi di ${lessons.length} lezioni?`}
      confirmLabel="Riesegui" onCancel={() => setConfirm(null)} confirmDisabled={!!unavailable}
      onConfirm={() => { if (confirm && !unavailable) batch.mutate(confirm); setConfirm(null) }}>
      {confirm === 'reingest'
        ? "Si rifanno anche la trascrizione degli audio e la lettura dei documenti: richiedono tempo. Scaletta e rielaborazione si rifanno con l'IA, con il loro costo. Le note di studio sui vecchi passaggi potrebbero risultare cambiate. Le versioni precedenti restano in Versioni."
        : "Scaletta e rielaborazione si rifanno con l'IA, con il loro costo. Le versioni precedenti restano in Versioni."}
    </ConfirmDialog>
  </Modal>
}
