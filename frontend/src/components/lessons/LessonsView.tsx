import { Tooltip } from '@/components/ui/tooltip'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Archive, Check, Brain, Calendar, CalendarRange, FileText, Info, List, ListFilter, Pin, Plus, Search, SquareCheck, SquareMinus, Tag, Trash2, User, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Link } from 'react-router'

import { api, errorMessage, unwrap, type Schemas } from '@/api/client'
import { exportLessonsMultiple } from '@/lib/fileStatus'
import { useSettings } from '@/api/settings'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

import { IconButton, IconLink } from '@/components/ui/icon-button'
import { LinkMenuButton, MenuButton, type MenuSection } from '@/components/ui/menu'
import { Modal } from '@/components/ui/modal'
import { useOpenNewLesson } from '@/components/shell/newLesson'
import { lessonTitle, type Lesson } from '@/lib/format'
import {
  GROUPING_LABELS, GROUP_CYCLE, groupBackground, PHONE_GROUP_LABELS, PHONE_SORT_LABELS, SORT_CYCLE, SORT_OPTIONS,
  STATUS_LABELS, groupLabel, lessonStatus, lessonSubtitle,
  type LessonStatus, type LessonsGrouping, type LessonsPrefs, type LessonsSort,
} from '@/lib/lessonsPage'
import type { LessonGroup } from '@/lib/lessonView'
import { useIsPhone } from '@/lib/phone'
import { selectionRecallPath } from '@/lib/recallView'
import { cn } from '@/lib/utils'
import { usePreference } from '@/lib/preferences'
import type { CustomStudyStatus } from '@/components/study/studyProgress'
import { MissingLessonsButton } from './MissingLessonsButton'
import { GroupStudyInfo } from './GroupStudyInfo'
import { SelectionDetails } from './SelectionDetails'

const GROUP_ICONS = { data: Calendar, mese: CalendarRange, materia: Tag, docente: User, nessuno: List } as const

// ---------------------------------------------------------------- intestazione

/** Azioni dell'intestazione: raggruppa (icone), ordina, cerca, seleziona; sul telefono Raggruppa e Ordina a un tocco. */
export function LessonsHeaderActions({
  prefs,
  onPrefs,
  query,
  onQuery,
  selecting,
  onSelecting,
  pinActive = false,
  pinLabel = 'Fissa la ricerca',
  pinDisabled = false,
  onTogglePin,
}: {
  prefs: LessonsPrefs
  onPrefs: (patch: Partial<LessonsPrefs>) => void
  query: string
  onQuery: (q: string) => void
  selecting: boolean
  onSelecting: (on: boolean) => void
  pinActive?: boolean
  pinLabel?: string
  pinDisabled?: boolean
  onTogglePin?: () => void
}) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [savedDateChoice, setSavedDateChoice] = useState<'data' | 'mese'>(() => (prefs.group === 'mese' ? 'mese' : 'data'))
  const dateChoice = prefs.group === 'data' || prefs.group === 'mese' ? prefs.group : savedDateChoice
  const DateIcon = dateChoice === 'mese' ? CalendarRange : Calendar
  const dateLabel = dateChoice === 'mese' ? 'Per mese' : 'Per data'
  const isDateActive = prefs.group === 'data' || prefs.group === 'mese'

  const handleDateClick = () => {
    if (prefs.group === 'data') {
      setSavedDateChoice('mese')
      onPrefs({ group: 'mese' })
    } else if (prefs.group === 'mese') {
      setSavedDateChoice('data')
      onPrefs({ group: 'nessuno' })
    } else if (prefs.group === 'nessuno') {
      setSavedDateChoice('data')
      onPrefs({ group: 'data' })
    } else {
      onPrefs({ group: savedDateChoice === 'mese' ? 'mese' : 'data' })
    }
  }

  const selectGroup = (group: LessonsGrouping) => {
    if (prefs.group === 'data' || prefs.group === 'mese') {
      setSavedDateChoice(prefs.group)
    }
    if (prefs.group === group) {
      onPrefs({ group: 'nessuno' })
    } else {
      onPrefs({ group })
    }
  }

  const phone = useIsPhone()
  const openNewLesson = useOpenNewLesson()
  const input = useRef<HTMLInputElement>(null)
  const sortSection: MenuSection = {
    label: 'Ordina',
    items: (Object.keys(SORT_OPTIONS) as LessonsSort[]).map((sort) => ({ label: SORT_OPTIONS[sort], checked: prefs.sort === sort, onSelect: () => onPrefs({ sort }) })),
  }

  const cycleGroup = () => {
    if (prefs.group === 'data' || prefs.group === 'mese') {
      setSavedDateChoice(prefs.group)
    }
    const nextIndex = (GROUP_CYCLE.indexOf(prefs.group) + 1) % GROUP_CYCLE.length
    onPrefs({ group: GROUP_CYCLE[nextIndex] })
  }

  const cycleSort = () => {
    const nextIndex = (SORT_CYCLE.indexOf(prefs.sort) + 1) % SORT_CYCLE.length
    onPrefs({ sort: SORT_CYCLE[nextIndex] })
  }

  const GroupIcon = GROUP_ICONS[prefs.group]

  return (
    <>
      {!phone ? (
        <>
          <div role="group" aria-label="Raggruppa" className="flex rounded-md bg-muted p-0.5 max-md:hidden">
            <IconButton
              label={dateLabel}
              icon={DateIcon}
              aria-pressed={isDateActive}
              className={cn('hover:bg-card', isDateActive && 'bg-card shadow-[0_1px_3px_color-mix(in_oklch,var(--fg)_10%,transparent)]')}
              onClick={handleDateClick}
            />
            <IconButton
              label={GROUPING_LABELS.materia}
              icon={GROUP_ICONS.materia}
              aria-pressed={prefs.group === 'materia'}
              className={cn('hover:bg-card', prefs.group === 'materia' && 'bg-card shadow-[0_1px_3px_color-mix(in_oklch,var(--fg)_10%,transparent)]')}
              onClick={() => selectGroup('materia')}
            />
            <IconButton
              label={GROUPING_LABELS.docente}
              icon={GROUP_ICONS.docente}
              aria-pressed={prefs.group === 'docente'}
              className={cn('hover:bg-card', prefs.group === 'docente' && 'bg-card shadow-[0_1px_3px_color-mix(in_oklch,var(--fg)_10%,transparent)]')}
              onClick={() => selectGroup('docente')}
            />
          </div>
          <MenuButton label="Ordina" icon={ListFilter} sections={[sortSection]} className="max-md:hidden" />
        </>
      ) : (
        <>
          <IconButton
            label={`Raggruppa: ${PHONE_GROUP_LABELS[prefs.group]} (tocca per cambiare)`}
            icon={GroupIcon}
            className="md:hidden"
            onClick={cycleGroup}
          />
          <IconButton
            label={`Ordina: ${PHONE_SORT_LABELS[prefs.sort]} (tocca per cambiare)`}
            icon={ListFilter}
            className="md:hidden"
            onClick={cycleSort}
          />
          <IconButton
            label="Mostra la ricerca"
            icon={Search}
            className="md:hidden"
            aria-expanded={searchOpen || !!query}
            active={searchOpen || !!query}
            onClick={() => {
              setSearchOpen(!searchOpen)
              if (!searchOpen) setTimeout(() => input.current?.focus())
            }}
          />
        </>
      )}
      <IconButton
        label={pinLabel}
        icon={Pin}
        active={pinActive}
        aria-pressed={pinActive}
        disabled={pinDisabled}
        className={cn(pinActive && '[&_svg]:fill-current')}
        onClick={onTogglePin}
      />
      {phone && (
        <IconButton
          label="Nuova lezione"
          icon={Plus}
          variant="solid"
          className="md:hidden"
          onClick={() => openNewLesson()}
          aria-haspopup="dialog"
        />
      )}
      {/* Un solo campo "Cerca": il landmark non ha un nome suo, che lo ripeterebbe. */}
      <form
        role="search"
        onSubmit={(event) => event.preventDefault()}
        className={cn(
          'flex w-[220px] items-center gap-2 rounded-md border px-2.5 py-1.5 text-muted-foreground focus-within:border-foreground',
          'max-md:order-last max-md:w-full max-md:basis-full max-md:py-2.5',
          !searchOpen && !query && 'max-md:hidden',
        )}
      >
        <Search className="size-4 shrink-0" aria-hidden />
        <input
          ref={input}
          id="lessons-search"
          type="search"
          aria-label="Cerca"
          placeholder="Cerca"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="w-full min-w-0 bg-transparent text-meta text-foreground outline-none max-md:text-body"
        />
      </form>
      <IconButton
        label="Seleziona"
        icon={SquareCheck}
        aria-pressed={selecting}
        active={selecting}
        onClick={() => onSelecting(!selecting)}
      />
    </>
  )
}

// ---------------------------------------------------------------- righe

const DOT_CLASSES: Record<LessonStatus, string> = {
  'in-corso': 'bg-muted-foreground animate-[rt-pulse_1.8s_ease-in-out_infinite]',
  'da-verificare': 'bg-amber-500',
  errore: 'bg-danger',
  pronta: 'bg-muted-foreground',
  'da-completare': 'border border-muted-foreground bg-transparent',
}

function StatusDot({ status }: { status: LessonStatus }) {
  return (
    <span className="flex h-lh w-1.5 shrink-0 items-center justify-center text-body" data-testid="lesson-status" data-status={status}>
      <span className={cn('block size-1.5 rounded-full', DOT_CLASSES[status])} aria-hidden />
      <span className="sr-only">{STATUS_LABELS[status]}</span>
    </span>
  )
}

export function LessonRow({ lesson, grouping, running, failedJob, selecting, selected, onSelect, highlighted }: {
  lesson: Lesson
  grouping: LessonsGrouping
  running: boolean
  failedJob?: Schemas['Job']
  selecting: boolean
  selected: boolean
  onSelect: (checked: boolean) => void
  highlighted?: boolean
}) {
  const title = lessonTitle(lesson)
  const subtitle = lessonSubtitle(lesson, grouping)
  const failed = !running && Boolean(failedJob) && !failedJob?.dismissed
  const broken = failed && lesson.phases.rewrite !== 'VALID'
  const failedTitle = failed ? (failedJob?.error_message || failedJob?.error || 'Elaborazione non riuscita.') : undefined
  const titleId = useId()
  const row = 'relative flex items-start gap-3 rounded-lg px-2.5 py-3 text-foreground no-underline transition-colors hover:bg-muted max-md:px-2 max-md:py-2.5'
  const text = (
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
      {selecting ? <span id={titleId} className="block text-body">{title}</span> :
        <Link id={titleId} to={`/lezioni/${lesson.id}`} className="block text-body after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-2 focus-visible:outline-ring">{title}</Link>}
      {subtitle && (
        <span className="block text-meta text-muted-foreground" data-testid="lesson-subtitle">
          {subtitle}
        </span>
      )}
      {failed && (
        <span className="inline-flex items-center gap-1 text-meta text-danger" data-testid="lesson-row-error" title={failedTitle}>
          <span aria-hidden>⚠</span> errore
        </span>
      )}
    </span>
  )
  // In selezione la riga è un'etichetta della casella (niente controlli dentro un link).
  return (
    <li data-testid="lesson-row" data-lesson-id={lesson.id} data-highlighted={highlighted ? 'true' : undefined}>
      {selecting ? (
        <label className={cn(row, 'cursor-pointer', selected && 'bg-accent/40')}>
          <Checkbox className="mt-0.5" label={`Seleziona ${title}`} checked={selected} onChange={onSelect} />
          <StatusDot status={lessonStatus(lesson, running, broken)} />
          {text}
          <div className="flex shrink-0 self-center items-center gap-2" data-testid="lesson-indicators">
            <div className="flex size-[34px] items-center justify-center max-md:size-10"><StudyRing lesson={lesson} interactive={false} /></div>
          </div>
        </label>
      ) : (
        <div className={cn(row, highlighted ? 'bg-accent' : 'transition-colors duration-500 motion-reduce:transition-none')}>
          <StatusDot status={lessonStatus(lesson, running, broken)} />
          {text}
          <div className="relative z-1 flex shrink-0 self-center items-center gap-2" data-testid="lesson-indicators">
            <div className="flex size-[34px] items-center justify-center max-md:size-10"><StudyRing lesson={lesson} /></div>
          </div>
        </div>
      )}
    </li>
  )
}

/** Anello sommato sulle unità della scaletta attuale, allineato sul margine delle righe.
 *  Ordine: apprese, in apprendimento, stati personalizzati (col loro colore), ignorate in fondo. */
export function StudyRing({ lesson, interactive = true }: { lesson: Lesson, interactive?: boolean }) {
  const settings = useSettings()
  const learned = lesson.study_learned ?? 0
  const ignored = lesson.study_ignored ?? 0
  const customStatuses = (settings.data?.stati_studio as CustomStudyStatus[] | undefined) ?? []
  const custom = customStatuses
    .map(status => ({ status, count: lesson.study_custom?.[status.id] ?? 0 }))
    .filter(entry => entry.count > 0)
  // gli stati personalizzati sono già contati in study_learning; quelli eliminati restano gialli
  const learning = (lesson.study_learning ?? 0) - custom.reduce((n, entry) => n + entry.count, 0)
  if (!learned && !learning && !ignored && !custom.length) return null
  const total = lesson.unit_count ?? 0
  const arc = (n: number) => total ? n / total * 100 : 0
  const segments: { key: string, n: number, className: string }[] = [
    { key: 'learned', n: learned, className: 'stroke-study-learned' },
    { key: 'learning', n: learning, className: 'stroke-study-learning' },
    ...custom.map(({ status, count }) => ({ key: status.id, n: count, className: cn('stroke-current', status.colore) })),
  ]
  const starts = segments.map((_, i) => segments.slice(0, i).reduce((sum, seg) => sum + arc(seg.n), 0))
  const customLabel = custom.map(({ status, count }) => ` · ${count} ${status.nome.toLowerCase()}`).join('')
  const label = `${learned} ${learned === 1 ? 'appresa' : 'apprese'}${customLabel} · ${Math.max(0, total - learned - ignored)} da apprendere · ${ignored} ${ignored === 1 ? 'ignorata' : 'ignorate'}`
  const dash = (a: number) => `${Math.max(0, a - 3)} ${100 - Math.max(0, a - 3)}`
  const ring = <>
    <svg width="19" height="19" viewBox="0 0 22 22" aria-hidden className="-rotate-90 fill-none stroke-[2.6]">
      <circle cx="11" cy="11" r="9" pathLength="100" className="stroke-study-track" />
      {segments.map(({ key, n, className }, i) => <circle key={key} data-testid={`study-ring-${key}`} cx="11" cy="11" r="9" pathLength="100" className={className} strokeDasharray={dash(arc(n))} strokeDashoffset={-starts[i]} />)}
      <circle cx="11" cy="11" r="9" pathLength="100" className="stroke-study-ignored" strokeDasharray={dash(arc(ignored))} strokeDashoffset={-(100 - arc(ignored))} />
    </svg>
    {total > 0 && learned + (lesson.study_learning ?? 0) + ignored >= total && <Check data-testid="lesson-study-complete" aria-hidden className="absolute size-2.5 text-study-learned" strokeWidth={1.5} />}
  </>
  // In selezione la riga è un'etichetta della casella: l'anello resta visibile ma non è un link.
  if (!interactive) return <span role="img" aria-label={label} title={label} data-testid="lesson-study-ring" className="relative flex size-full items-center justify-center">{ring}</span>
  return <Tooltip content={label} describe={false}>{trigger => <Link {...trigger} to={`/studio/lezione/${lesson.id}`} aria-label={label} data-testid="lesson-study-ring" className="relative flex size-full items-center justify-center rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
    {ring}
  </Link>}</Tooltip>
}

function GroupHeader({
  group,
  grouping,
  selecting,
  selectedCount,
  onSelectGroup,
  pinned = false,
  hidePin = false,
  onTogglePin,
}: {
  group: LessonGroup
  grouping: LessonsGrouping
  selecting: boolean
  selectedCount: number
  onSelectGroup: (checked: boolean) => void
  pinned?: boolean
  hidePin?: boolean
  onTogglePin?: () => void
}) {
  const label = groupLabel(group, grouping)
  const pinLabel = pinned ? `Togli ${label} dalla cima` : `Fissa in cima ${label}`
  // Recall su un gruppo: si seleziona il gruppo (o le lezioni che si vogliono) e Recall nella barra in basso.
  return (
    <div className="group/header flex items-center gap-2 px-2.5 pt-1 pb-0.5 max-md:gap-2 max-md:px-2">
      {selecting && (
        <Checkbox
          label={`Seleziona il gruppo ${label}`}
          checked={selectedCount > 0 && selectedCount === group.lessons.length}
          indeterminate={selectedCount > 0 && selectedCount < group.lessons.length}
          onChange={onSelectGroup}
        />
      )}
      {!hidePin && (
        <IconButton
          icon={Pin}
          label={pinLabel}
          aria-pressed={pinned}
          data-testid="group-pin"
          className={cn(
            'size-5 min-h-5 min-w-5 [&_svg]:size-3.5 max-md:size-7 max-md:min-h-7 max-md:min-w-7 max-md:[&_svg]:size-4',
            pinned
              ? 'opacity-100 text-success [&_svg]:fill-current'
              : 'text-muted-foreground opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 max-md:opacity-100',
          )}
          onClick={onTogglePin}
        />
      )}
      <GroupStudyInfo
        label={label}
        lessons={group.lessons}
        className="size-5 min-h-5 min-w-5 text-muted-foreground opacity-0 group-hover/header:opacity-100 group-focus-within/header:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [&_svg]:size-3.5 [@media(hover:none)]:opacity-100 max-md:size-7 max-md:min-h-7 max-md:min-w-7 max-md:opacity-100 max-md:[&_svg]:size-4"
      />
      <h2 className="flex min-w-0 flex-1 items-center gap-1.5 text-meta font-semibold uppercase tracking-[.05em] text-muted-foreground">{label}{grouping !== 'nessuno' && <MissingLessonsButton grouping={grouping} groupKey={group.key} />}</h2>
    </div>
  )
}

// ---------------------------------------------------------------- elenco e selezione

export function LessonsList({
  groups,
  grouping,
  running,
  failedJobs,
  selecting,
  selected,
  onSelected,
  highlightedLessonId,
  pinnedGroupKey,
  hideGroupPins = false,
  onToggleGroupPin,
}: {
  groups: LessonGroup[]
  grouping: LessonsGrouping
  running: Set<number>
  failedJobs?: ReadonlyMap<number, Schemas['Job']>
  selecting: boolean
  selected: Set<number>
  onSelected: (next: Set<number>) => void
  highlightedLessonId?: number | null
  pinnedGroupKey?: string
  hideGroupPins?: boolean
  onToggleGroupPin?: (key: string) => void
}) {
  const background = useSettings().data?.preferences?.sfondo_gruppi
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(selected)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    onSelected(next)
  }
  return (
    <div className="flex flex-col gap-3">
      {groups.map((group, index) => (
        <section
          key={group.key || '-'}
          aria-label={grouping !== 'nessuno' ? groupLabel(group, grouping) : undefined}
          className={cn('rounded-xl px-1.5 pt-2.5 pb-1.5', (background === 'niente' || grouping === 'nessuno') && 'px-0 pt-0 pb-0')}
          style={{ background: grouping !== 'nessuno' ? groupBackground(index, background) : undefined }}
          data-testid="lesson-group"
          data-group={group.key}
        >
          {grouping !== 'nessuno' && (
            <GroupHeader
              group={group}
              grouping={grouping}
              selecting={selecting}
              selectedCount={group.lessons.filter((l) => selected.has(l.id)).length}
              onSelectGroup={(on) => toggle(group.lessons.map((l) => l.id), on)}
              pinned={!hideGroupPins && pinnedGroupKey !== undefined && group.key === pinnedGroupKey}
              hidePin={hideGroupPins}
              onTogglePin={onToggleGroupPin ? () => onToggleGroupPin(group.key) : undefined}
            />
          )}
          <ul className="flex flex-col">
            {group.lessons.map((lesson) => (
              <LessonRow
                key={lesson.id}
                lesson={lesson}
                grouping={grouping}
                running={running.has(lesson.id)}
                failedJob={failedJobs?.get(lesson.id)}
                selecting={selecting}
                selected={selected.has(lesson.id)}
                onSelect={(on) => toggle([lesson.id], on)}
                highlighted={lesson.id === highlightedLessonId}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Barra in basso con le azioni sulla selezione (schermata 01b): Recall, Scarica Markdown, Scarica zip, Elimina, Annulla. */
export function SelectionBar({ lessons, visibleLessons, onSelectAll, onCancel, onDeleted }: {
  lessons: Lesson[]
  visibleLessons: Lesson[]
  onSelectAll: (selected: boolean) => void
  onCancel: () => void
  onDeleted: (ids: number[]) => void
}) {
  const selectedIds = new Set(lessons.map((l) => l.id))
  const allSelected = visibleLessons.length > 0 && visibleLessons.every((l) => selectedIds.has(l.id))
  const finals = lessons.filter((l) => l.phases.build === 'VALID')
  const ready = lessons.filter((l) => l.phases.rewrite === 'VALID')
  const [deleting, setDeleting] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [exportStudy, setExportStudy] = usePreference('export.study', true)
  const [exporting, setExporting] = useState(false)

  const runExport = (format: 'pdf' | 'zip') => {
    setExporting(true)
    void exportLessonsMultiple({
      ids: lessons.map((l) => l.id),
      format,
      name: 'Lezioni selezionate',
      study: format === 'zip' && exportStudy,
    }).finally(() => {
      setExporting(false)
    })
  }

  return (
    <div
      role="region"
      aria-label="Selezione"
      data-testid="selection-bar"
      className="fixed bottom-[18px] left-1/2 z-10 flex max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col gap-2 rounded-lg border bg-card py-2 pl-4 pr-3 shadow-panel md:left-[calc(50%+var(--rail-width)/2)] md:max-w-[calc(100vw-88px)] max-md:bottom-[calc(76px+env(safe-area-inset-bottom))]"
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <span className="mr-1 text-meta" aria-live="polite" data-testid="selection-count">
          {lessons.length === 1 ? '1 selezionata' : `${lessons.length} selezionate`}
        </span>
        <IconButton
          label={allSelected ? 'Deseleziona tutto' : 'Seleziona tutto'}
          icon={allSelected ? SquareMinus : SquareCheck}
          side="top"
          unavailable={visibleLessons.length === 0 ? 'nessuna lezione visibile' : null}
          onClick={() => onSelectAll(!allSelected)}
        />
        <IconButton label="Dettagli della selezione" icon={Info} side="top" aria-haspopup="dialog"
          unavailable={lessons.length === 0 ? 'nessuna lezione selezionata' : null}
          onClick={() => setDetailsOpen(true)} />
        <IconLink
          label="Ripasso sulle lezioni selezionate"
          icon={Brain}
          side="top"
          to={ready.length ? selectionRecallPath(ready.map((l) => l.id)) : '/'}
          unavailable={lessons.length === 0 ? 'nessuna lezione selezionata' : ready.length === 0 ? 'nessuna lezione selezionata ha la rielaborazione' : null}
        />
        <IconButton
          label="Esporta PDF"
          icon={FileText}
          side="top"
          onClick={() => runExport('pdf')}
          unavailable={exporting ? 'esportazione in corso' : lessons.length === 0 ? 'nessuna lezione selezionata' : finals.length === 0 ? 'nessuna lezione selezionata ha il documento finale' : null}
          hint={finals.length < lessons.length && finals.length > 0 ? `${finals.length} di ${lessons.length} lezioni hanno il documento finale` : undefined}
        />
        <LinkMenuButton label="Esporta lezioni (.rt)" icon={Archive} side="top"
          unavailable={exporting ? 'esportazione in corso' : lessons.length === 0 ? 'nessuna lezione selezionata' : null}
          items={[
            { label: 'Includi lo stato di studio', checked: exportStudy, onSelect: () => setExportStudy(!exportStudy) },
            { label: 'Esporta lezioni (.rt)', onSelect: () => runExport('zip') },
          ]} />
        <IconButton
          label="Elimina le lezioni selezionate"
          icon={Trash2}
          side="top"
          aria-haspopup="dialog"
          unavailable={lessons.length === 0 ? 'nessuna lezione selezionata' : null}
          onClick={() => setDeleting(true)}
        />
        <IconButton label="Annulla" icon={X} side="top" onClick={onCancel} />
      </div>
      {detailsOpen && <SelectionDetails lessons={lessons} open onClose={() => setDetailsOpen(false)} />}
      {deleting && <DeleteSelection lessons={lessons} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </div>
  )
}

type DeleteFailure = { lesson: Lesson; error: string }

/** Conferma e eliminazione delle lezioni selezionate, una per una (DELETE /lessons/{id}); gli errori restano per lezione. */
function DeleteSelection({ lessons, onClose, onDeleted }: { lessons: Lesson[]; onClose: () => void; onDeleted: (ids: number[]) => void }) {
  const [targets] = useState(lessons)
  const [typed, setTyped] = useState('')
  const [failures, setFailures] = useState<DeleteFailure[] | null>(null)
  const inputId = useId()
  const client = useQueryClient()
  const deletion = useMutation({
    mutationFn: async () => {
      const done: number[] = []
      const failed: DeleteFailure[] = []
      for (const lesson of targets) {
        try {
          await unwrap(api.DELETE('/api/v1/lessons/{lesson_id}', { params: { path: { lesson_id: lesson.id } } }))
          done.push(lesson.id)
        } catch (error) {
          failed.push({ lesson, error: errorMessage(error) })
        }
      }
      return { done, failed }
    },
    onSuccess: ({ done, failed }) => {
      void client.invalidateQueries({ queryKey: ['lessons'] })
      onDeleted(done)
      if (failed.length) setFailures(failed)
      else onClose()
    },
  })
  const count = targets.length === 1 ? 'la lezione selezionata' : `le ${targets.length} lezioni selezionate`
  return (
    <Modal open onClose={onClose} title={failures ? 'Alcune lezioni non sono state eliminate' : `Eliminare ${count}?`} testId="delete-selection">
      {failures ? (
        <div className="mt-4 flex flex-col gap-3 text-meta">
          <ul className="flex flex-col gap-1.5" data-testid="delete-failures">
            {failures.map(({ lesson, error }) => (
              <li key={lesson.id}><span className="font-semibold">{lessonTitle(lesson)}</span>: <span className="text-danger">{error}</span></li>
            ))}
          </ul>
          <div className="flex justify-end"><Button size="sm" onClick={onClose}>Chiudi</Button></div>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-col gap-2 text-meta"
          onSubmit={(event) => {
            event.preventDefault()
            if (typed === 'confermo') deletion.mutate()
          }}
        >
          <ul className="mb-1 flex max-h-40 flex-col gap-0.5 overflow-auto text-body">
            {targets.map((lesson) => <li key={lesson.id}>{lessonTitle(lesson)}</li>)}
          </ul>
          <label htmlFor={inputId}>Eliminare definitivamente {targets.length === 1 ? 'la lezione e tutti i suoi file' : 'queste lezioni e tutti i loro file'}? Scrivi confermo</label>
          <input id={inputId} className="min-h-10 rounded-md border bg-card p-2 text-body" value={typed} autoFocus onChange={(event) => setTyped(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Annulla</Button>
            <Button type="submit" variant="destructive" size="sm" disabled={typed !== 'confermo' || deletion.isPending}>
              {deletion.isPending ? 'Elimino…' : 'Elimina'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
