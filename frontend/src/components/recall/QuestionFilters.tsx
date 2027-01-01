import { Brain, CheckCheck, ListChecks, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { DatePicker } from '@/components/ui/date-time-picker'
import { SearchHelp } from '@/components/shell/SearchHelp'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select'
import { Select } from '@/components/ui/select'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { cn } from '@/lib/utils'
import type { QuestionFilters } from '@/lib/questionPool'

function today() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Selezione a mano: l'altezza è fissa, così accendendola niente si sposta. */
export function QuestionSelectionBar({ active, count, allSelected, hasResults, onToggle, onSelectAll }: {
  active: boolean
  count: number
  /** Tutte le filtrate sono già scelte: il pulsante le toglie. */
  allSelected: boolean
  hasResults: boolean
  onToggle: () => void
  onSelectAll: () => void
}) {
  return (
    <div className="flex h-13 shrink-0 items-center gap-1 border-b pl-2.5 pr-4">
      <IconButton label="Seleziona domande" icon={ListChecks} active={active} aria-pressed={active} onClick={onToggle} />
      <IconButton label={allSelected ? 'Togli tutte le filtrate' : 'Seleziona tutte le filtrate'} icon={CheckCheck}
        unavailable={!active ? 'accendi prima la selezione' : !hasResults ? 'nessuna domanda' : null} onClick={onSelectAll} />
      <span className={cn('ml-auto text-meta tabular-nums', !active && 'invisible')} role="status" data-testid="question-pool-count">
        <strong className="font-semibold">{count}</strong> {count === 1 ? 'scelta' : 'scelte'}
      </span>
    </div>
  )
}

export function QuestionReviewButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <Button className="w-full" disabled={count === 0} onClick={onClick} data-testid="question-review-start">
      <Brain aria-hidden />Ripassa {count}
    </Button>
  )
}

/** I soli filtri, senza contenitore. */
export function QuestionFiltersContent({ filters, onChange, lessonLabel, units, types }: {
  filters: QuestionFilters
  onChange: (filters: QuestionFilters) => void
  /** Titolo della lezione precisa, o «3 lezioni». */
  lessonLabel: string
  units: { id: string; label: string }[]
  types: MultiSelectOption[][]
}) {
  const isToday = filters.date === today()
  const unseen = filters.visibility === 'unseen'
  const exact = filters.lessonIds.length > 0
  return (
    <>
      <section aria-labelledby="question-filter-lessons" className="grid grid-cols-1 gap-3 border-b px-4 py-4">
        <h3 id="question-filter-lessons" className="text-meta font-semibold text-muted-foreground">Lezioni</h3>
        {exact ? (
          <div className="flex h-9 items-center rounded-md bg-accent pl-3 text-sm font-medium text-accent-foreground" data-testid="question-filter-exact-lesson">
            <span className="min-w-0 flex-1 truncate" title={lessonLabel}>{lessonLabel}</span>
            <IconButton label="Togli la lezione" icon={X} className="text-accent-foreground [&_svg]:size-3.5"
              onClick={() => onChange({ ...filters, lessonIds: [], unit: '' })} />
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <Input type="search" aria-label="Cerca lezione" value={filters.lesson} placeholder="Materia, docente o titolo"
              className="placeholder:text-muted-foreground"
              onChange={event => onChange({ ...filters, lesson: event.target.value, unit: '' })} />
            <SearchHelp of="lezioni" />
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2">
          <DatePicker id="question-filter-date" label="Data" value={filters.date}
            className="flex-1 border-transparent bg-muted focus-within:bg-card"
            onChange={date => onChange({ ...filters, date })} />
          <Chip className="min-h-(--control-size)" active={isToday} aria-pressed={isToday}
            onClick={() => onChange({ ...filters, date: isToday ? '' : today() })}>Oggi</Chip>
          {filters.date && <IconButton label="Cancella data" icon={X} onClick={() => onChange({ ...filters, date: '' })} />}
        </div>
        <Select aria-label="Unità" value={filters.unit} disabled={units.length === 0}
          onChange={event => onChange({ ...filters, unit: event.target.value })}>
          <option value="">{units.length ? 'Tutte le unità' : 'Unità: scegli una lezione'}</option>
          {units.map(unit => <option key={unit.id} value={unit.id}>{unit.label}</option>)}
        </Select>
      </section>
      <section aria-labelledby="question-filter-questions" className="grid grid-cols-1 gap-3 px-4 py-4">
        <h3 id="question-filter-questions" className="text-meta font-semibold text-muted-foreground">Domande</h3>
        <MultiSelect label="Tipo di domanda" allLabel="Tutti i tipi" groups={types} value={filters.types} testId="question-filter-types"
          onChange={value => onChange({ ...filters, types: value })} />
        <SlideToggle label="Già poste" value={filters.visibility}
          options={[{ value: 'seen', label: 'Già poste' }, { value: 'unseen', label: 'Da porre' }, { value: 'all', label: 'Tutte' }]}
          onChange={visibility => onChange(visibility === 'unseen'
            ? { ...filters, visibility, schedule: 'all', outcome: 'all' }
            : { ...filters, visibility })} />
        <SlideToggle label="Scadenza" value={filters.schedule} disabled={unseen}
          options={[{ value: 'due', label: 'In scadenza' }, { value: 'all', label: 'Tutte' }]}
          onChange={schedule => onChange({ ...filters, schedule })} />
        <SlideToggle label="Esito" value={filters.outcome} disabled={unseen}
          options={[{ value: 'sbagliata', label: 'Sbagliate' }, { value: 'corretta', label: 'Corrette' }, { value: 'all', label: 'Tutte' }]}
          onChange={outcome => onChange({ ...filters, outcome })} />
        <div className="flex items-center gap-1">
          <Input type="search" aria-label="Cerca domande" className="placeholder:text-muted-foreground"
            value={filters.question} placeholder="Domanda, alternative o tua risposta"
            onChange={event => onChange({ ...filters, question: event.target.value })} />
          <SearchHelp of="domande" />
        </div>
      </section>
    </>
  )
}
