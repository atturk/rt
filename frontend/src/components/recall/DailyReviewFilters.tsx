import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { MathText } from '@/components/MathText'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { DatePicker } from '@/components/ui/date-time-picker'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { lessonTitle } from '@/lib/format'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { reviewQuestionKey, type ReviewFilters, type ReviewResult } from './useDailyQuestionFilter'

export const DAILY_FILTERS_ID = 'daily-review-filters'

function today() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function DailyReviewFilters({ filters, onChange, onlyFiltered, onOnlyFiltered, onClose }: {
  filters: ReviewFilters
  onChange: (filters: ReviewFilters) => void
  onlyFiltered: boolean
  onOnlyFiltered: (enabled: boolean) => void
  onClose: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  const isToday = filters.date === today()
  const unseen = filters.visibility === 'unseen'

  return (
    <aside id={DAILY_FILTERS_ID} aria-labelledby="daily-review-filters-title" aria-describedby="daily-filter-apply-hint"
      className="self-stretch border-b bg-card md:sticky md:top-(--header-height) md:order-last md:h-[calc(100dvh-var(--header-height))] md:w-[340px] md:shrink-0 md:self-start md:overflow-y-auto md:border-b-0 md:border-l">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <h2 id="daily-review-filters-title" ref={heading} tabIndex={-1} className="text-body font-semibold outline-none">Filtri</h2>
        <IconButton label="Chiudi pannello filtri" icon={X} onClick={onClose} />
      </div>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-4">
        <label htmlFor="daily-filter-only" className="text-body font-medium">Solo filtrate</label>
        <Switch id="daily-filter-only" label="Solo filtrate" checked={onlyFiltered} onChange={onOnlyFiltered} />
      </div>
      <section aria-labelledby="daily-filter-lessons" className="grid gap-3 border-b px-4 py-4">
        <h3 id="daily-filter-lessons" className="text-meta font-semibold uppercase tracking-wide text-muted-foreground">Filtra lezioni</h3>
        <div className="grid gap-1.5">
          <label htmlFor="daily-filter-lesson" className="text-meta font-medium">Cerca lezione</label>
          <Input id="daily-filter-lesson" type="search" value={filters.lesson} placeholder="Materia, docente o titolo"
            className="placeholder:text-muted-foreground"
            onChange={e => onChange({ ...filters, lesson: e.target.value })} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="daily-filter-date" className="text-meta font-medium">Data</label>
          <div className="flex min-w-0 items-center gap-2">
            <DatePicker id="daily-filter-date" label="Data" value={filters.date}
              className="flex-1 border-transparent bg-muted focus-within:bg-card"
              onChange={date => onChange({ ...filters, date })} />
            <Chip className="min-h-(--control-size)" active={isToday} aria-pressed={isToday}
              onClick={() => onChange({ ...filters, date: isToday ? '' : today() })}>Oggi</Chip>
            {filters.date && <IconButton label="Cancella data" icon={X} onClick={() => onChange({ ...filters, date: '' })} />}
          </div>
        </div>
      </section>
      <section aria-labelledby="daily-filter-questions" className="grid gap-3 px-4 py-4">
        <h3 id="daily-filter-questions" className="text-meta font-semibold uppercase tracking-wide text-muted-foreground">Filtra domande</h3>
        <SlideToggle label="Visibilità" value={filters.visibility}
          options={[{ value: 'seen', label: 'Già viste' }, { value: 'unseen', label: 'Mai viste' }, { value: 'all', label: 'Tutte' }]}
          onChange={visibility => onChange(visibility === 'unseen'
            ? { ...filters, visibility, schedule: 'all', outcome: 'all' }
            : { ...filters, visibility })} />
        <SlideToggle label="Scadenza" value={filters.schedule} disabled={unseen}
          options={[{ value: 'due', label: 'In scadenza' }, { value: 'all', label: 'Tutte' }]}
          onChange={schedule => onChange({ ...filters, schedule })} />
        <SlideToggle label="Esito" value={filters.outcome} disabled={unseen}
          options={[{ value: 'sbagliata', label: 'Sbagliate' }, { value: 'corretta', label: 'Corrette' }, { value: 'all', label: 'Tutte' }]}
          onChange={outcome => onChange({ ...filters, outcome })} />
        <div className="grid gap-1.5">
          <label htmlFor="daily-filter-question" className="text-meta font-medium">Cerca domande</label>
          <Textarea id="daily-filter-question" rows={2} className="resize-none px-3 py-2 text-sm placeholder:text-muted-foreground"
            value={filters.question}
            placeholder="Domanda, alternative o tua risposta"
            onChange={e => onChange({ ...filters, question: e.target.value })} />
        </div>
        <p id="daily-filter-apply-hint" className="text-meta text-muted-foreground">Chiudi questo pannello per applicare</p>
      </section>
    </aside>
  )
}

export function DailyQuestionsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Caricamento delle domande filtrate" className="divide-y rounded-lg border bg-card">
      {[70, 55, 80, 65].map(width => (
        <div key={width} className="space-y-2.5 px-4 py-4" aria-hidden>
          <div className="rt-skeleton h-3 w-1/4 rounded" />
          <div className="rt-skeleton h-4 rounded" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  )
}

const RESULTS_STEP = 100

export function DailyQuestionResults({ results }: { results: ReviewResult[] }) {
  const [limit, setLimit] = useState(RESULTS_STEP)
  if (!results.length) return <p role="status" className="text-body text-muted-foreground">Nessuna domanda corrisponde ai filtri.</p>
  return (
    <ul aria-label="Domande filtrate" className="divide-y rounded-lg border bg-card">
      {results.slice(0, limit).map(({ lesson, question_id, question_text, due, seen, outcome }) => (
        <li key={reviewQuestionKey(lesson.id, question_id)} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3.5">
          <div className="min-w-[min(100%,14rem)] flex-1">
            <p className="mb-1 text-meta text-muted-foreground">
              {[lessonTitle(lesson), subjectName(lesson.materia), shortDate(lesson.data)].filter(Boolean).join(' · ')}
            </p>
            <p className="wrap-anywhere text-body font-medium"><MathText text={question_text} /></p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {due && <Badge tone="warning">In scadenza</Badge>}
            {outcome === 'corretta' && <Badge tone="success">Corretta</Badge>}
            {outcome === 'sbagliata' && <Badge tone="danger">Sbagliata</Badge>}
            {outcome === 'parziale' && <Badge>Parziale</Badge>}
            {!seen && <Badge>Mai vista</Badge>}
          </div>
        </li>
      ))}
      {results.length > limit && (
        <li className="flex justify-center px-4 py-3">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + RESULTS_STEP)}>Mostra altre {Math.min(RESULTS_STEP, results.length - limit)}</Button>
        </li>
      )}
    </ul>
  )
}
