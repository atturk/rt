import { useSearchParams } from 'react-router'
import { shiftVisibleDay, useCalendarDays, useCalendarOptions } from '@/lib/calendarDays'
import { useScreenPanel } from '@/lib/screenPanel'
import { CalendarSettingsPanel } from '@/components/calendar/CalendarSettings'
import { ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { errorMessage } from '@/api/client'
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Calendar as CalendarIcon,
  CalendarSearch,
  LayoutGrid,
  ListChecks,
  CalendarRange,
  CalendarDays,
  CalendarSync,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Info,
  Pencil,
  Rows3,
} from 'lucide-react'

import {
  useCalendarWeek,
  useSetPeriodStart,
  useCalendarYear,
  useCalendarTemplate,
  useCreateOverride,
  useCreateTemplateEntry,
  useDeleteOverride,
  useDeleteTemplateEntry,
  useLinkLesson,
  useSetDayState,
  useSetEntryState,
  type CalendarDayStateSet,
  type CalendarDayView,
  type CalendarEntryStateSet,
  type CalendarEventView,
} from '@/api/calendar'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useIsNarrow, useIsPhone } from '@/lib/phone'
import {
  AddEventPopup,
  DayMenuPopup,
  EventPopup,
  WeekInfoPopup,
  type EventFormValues,
  type PopupAnchor,
} from '@/components/calendar/CalendarPopups'
import { CalendarWeekGrid } from '@/components/calendar/CalendarWeekGrid'
import { CalendarDayList } from '@/components/calendar/CalendarDayList'
import { CalendarYearView, calendarYearGridClass } from '@/components/calendar/CalendarYearView'
import { CalendarClipboardActions } from '@/components/calendar/CalendarClipboardActions'
import { WeekRangePopup } from '@/components/calendar/WeekRangePopup'
import { academicYear, academicWeeks, weekRangesLabel, type WeekRange } from '@/components/calendar/weekRange'
import { useClickExpand } from '@/lib/useClickExpand'
import { eventUnavailable } from '@/components/calendar/recordingAssignments'

const PrepareLessonsDialog = lazy(() => import('@/components/calendar/PrepareLessonsDialog')
  .then(module => ({ default: module.PrepareLessonsDialog })))

// Date in ora locale: toISOString() passa per UTC e sbaglia giorno vicino a mezzanotte e al cambio d'ora.
function toLocalIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function fromLocalIso(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function shiftDate(isoDate: string, daysOffset: number): string {
  const d = fromLocalIso(isoDate)
  d.setDate(d.getDate() + daysOffset)
  return toLocalIso(d)
}

function getTodayIso(): string {
  return toLocalIso(new Date())
}

const hoverSnapshot = () => typeof window.matchMedia === 'function' ? window.matchMedia('(hover: hover)').matches : true
const subscribeHover = (change: () => void) => {
  const media = window.matchMedia?.('(hover: hover)')
  media?.addEventListener('change', change)
  return () => media?.removeEventListener('change', change)
}

export function CalendarPage() {
  const [search] = useSearchParams()
  const requestedDate = search.get('data')
  const requestedEvent = search.get('evento')
  const periodStart = useSetPeriodStart()
  const isPhone = useIsPhone()
  const narrowWeek = useIsNarrow()
  const hover = useSyncExternalStore(subscribeHover, hoverSnapshot, () => true) && !isPhone
  const [currentDate, setCurrentDate] = useState(() => requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : getTodayIso())
  const [calendarView, setCalendarView] = useState<'week' | 'day' | 'year'>(() => {
    if (requestedEvent) return 'week'
    try { const saved = localStorage.getItem('rt-device:calendar-view'); return saved === 'day' || saved === 'year' ? saved : 'week' } catch { return 'week' }
  })
  const setView = (view: 'week' | 'day' | 'year') => {
    if (view !== calendarView) setSelectedWeeks([])
    setCalendarView(view)
    try { localStorage.setItem('rt-device:calendar-view', view) } catch { /* La vista resta nella pagina. */ }
    setEditing(null)
    setRangeEdit([])
    setMultiple(false)
    setMenuOpen(false)
    closeAllPopups()
  }
  const [jumpAnchor, setJumpAnchor] = useState<PopupAnchor | null>(null)
  const [selectedWeeks, setSelectedWeeks] = useState<string[]>([])
  const [multiple, setMultiple] = useState(false)
  const { open: menuOpen, setOpen: setMenuOpen, ref: pencil } = useClickExpand<HTMLDivElement>()
  const annual = calendarView === 'year'
  const year = Math.max(2025, Math.min(2035, academicYear(currentDate)))
  const yearQuery = useCalendarYear(academicWeeks(year)[0], annual)
  const [editing, setEditing] = useState<'week' | 'tpl' | 'range' | null>(null)
  const [rangeEdit, setRangeEdit] = useState<WeekRange[]>([])
  const [rangeAnchor, setRangeAnchor] = useState<PopupAnchor | null>(null)

  // Popups state: dell'ora si tiene solo la chiave, i dati si leggono sempre dalla settimana aggiornata
  const [activeEventRef, setActiveEvent] = useState<{
    event: CalendarEventView
    anchor: PopupAnchor
  } | null>(null)
  const [activeDayMenu, setActiveDayMenu] = useState<{
    day: CalendarDayView
    anchor: PopupAnchor
    trigger: HTMLButtonElement
  } | null>(null)
  const [prepareDate, setPrepareDate] = useState<string | null>(null)
  const prepareTrigger = useRef<HTMLButtonElement>(null)
  const todayButton = useRef<HTMLButtonElement>(null)
  const [infoAnchor, setInfoAnchor] = useState<PopupAnchor | null>(null)
  const [addSlot, setAddSlot] = useState<{
    day: CalendarDayView
    hour: number
    anchor: PopupAnchor
  } | null>(null)
  const [editSlot, setEditSlot] = useState<{
    event: CalendarEventView
    anchor: PopupAnchor
  } | null>(null)

  // API queries & mutations
  const weekQuery = useCalendarWeek(currentDate)
  useEffect(() => {
    if (!requestedDate || !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) return
    // oxlint-disable-next-line react/set-state-in-effect
    setCurrentDate(requestedDate)
  }, [requestedDate])
  useEffect(() => {
    if (!requestedEvent || !weekQuery.data) return
    const prefix = isPhone || narrowWeek || calendarView === 'day' ? 'calendar-mobile-event-' : 'calendar-event-'
    const element = document.querySelector(`[data-testid="${prefix}${CSS.escape(requestedEvent)}"]`)
    element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element?.classList.add('rt-media-flash')
    const timer = setTimeout(() => element?.classList.remove('rt-media-flash'), 2400)
    return () => { clearTimeout(timer); element?.classList.remove('rt-media-flash') }
  }, [requestedEvent, requestedDate, weekQuery.data, isPhone, narrowWeek, calendarView])
  const templateQuery = useCalendarTemplate()
  const createTpl = useCreateTemplateEntry()
  const deleteTpl = useDeleteTemplateEntry()
  const createOv = useCreateOverride()
  const deleteOv = useDeleteOverride()
  const setDayStateMutation = useSetDayState()
  const setEntryStateMutation = useSetEntryState()
  const linkLessonMutation = useLinkLesson()

  const week = weekQuery.data
  const [visibleDays] = useCalendarDays()
  const [options] = useCalendarOptions()
  const [settingsOpen, setSettingsOpen] = useScreenPanel()
  const allDays = (week?.days ?? []).filter((d) => visibleDays.includes(d.day_of_week))
  // Modificando l'orario le ore annullate si vedono sempre: il loro posto è occupato.
  const days = options.cancelled || editing ? allDays
    : allDays.map((d) => ({ ...d, events: (d.events ?? []).filter((ev) => ev.status !== 'annullata') }))
  // L'etichetta segue i giorni mostrati (lun–ven se sabato e domenica sono nascosti).
  const first = days[0], last = days[days.length - 1]
  const weekLabel = !first || !last || visibleDays.length === 7 ? week?.label
    : first === last ? `${first.day_number} ${first.month_name}`
    : first.month_name === last.month_name ? `${first.day_number}–${last.day_number} ${first.month_name}`
    : `${first.day_number} ${first.month_name} – ${last.day_number} ${last.month_name}`
  const outsideRange = editing === 'range' && (!week || !rangeEdit.some(r => week.start_date >= r.from && week.start_date < r.to))
  const gridEditing = outsideRange ? null : editing
  const targetRanges: Array<{ from: string; to?: string }> = editing === 'range' ? rangeEdit : week ? [{ from: week.start_date }] : []
  const liveEvent = activeEventRef
    ? allDays
        .flatMap((d) => d.events)
        .find((ev) => ev?.key === activeEventRef.event.key && ev?.date === activeEventRef.event.date)
    : undefined
  const activeEvent = activeEventRef
    ? { event: liveEvent ?? activeEventRef.event, anchor: activeEventRef.anchor }
    : null
  // Il giorno mostrato in vista giorno segue la data corrente (oggi all'apertura).
  const selectedDayIndex = Math.max(
    0,
    days.findIndex((d) => d.date === currentDate),
  )
  const dayMode = !annual && (isPhone || calendarView === 'day' || narrowWeek)
  const day = days[selectedDayIndex]
  const calendarQuery = annual ? yearQuery : weekQuery
  // Incolla solo sulle settimane visibili, anche durante il cambio di anno.
  const selectedInYear = yearQuery.data?.filter(w => selectedWeeks.includes(w.start_date)).map(w => w.start_date) ?? []

  function closeAllPopups() {
    setJumpAnchor(null)
    setRangeAnchor(null)
    setActiveEvent(null)
    setActiveDayMenu(null)
    setInfoAnchor(null)
    setAddSlot(null)
    setEditSlot(null)
  }

  function prepareLessons(date: string, trigger: HTMLButtonElement) {
    prepareTrigger.current = trigger
    closeAllPopups()
    setPrepareDate(date)
  }

  // Il dialogo viene smontato insieme alla finestra. Dopo l'invio il comando può sparire.
  useEffect(() => {
    if (prepareDate || !prepareTrigger.current) return
    const trigger = prepareTrigger.current
    prepareTrigger.current = null
    if (trigger.isConnected) trigger.focus()
    else todayButton.current?.focus()
  }, [prepareDate])

  function handlePrev() {
    closeAllPopups()
    setCurrentDate((cur) => annual ? academicWeeks(Math.max(2025, year - 1))[0] : dayMode ? shiftVisibleDay(cur, -1, visibleDays) : shiftDate(cur, -7))
  }

  function handleNext() {
    closeAllPopups()
    setCurrentDate((cur) => annual ? academicWeeks(Math.min(2035, year + 1))[0] : dayMode ? shiftVisibleDay(cur, 1, visibleDays) : shiftDate(cur, 7))
  }

  function handleToday() {
    closeAllPopups()
    setCurrentDate(getTodayIso())
  }

  function handleRemoveEvent(ev: CalendarEventView) {
    if (outsideRange) return
    if (editing === 'week') {
      if (ev.override_id) {
        deleteOv.mutate(ev.override_id)
      } else if (ev.template_entry_id) {
        createOv.mutate({
          date: ev.date,
          action: 'removed',
          template_entry_id: ev.template_entry_id,
        })
      }
    } else if (editing === 'tpl' || editing === 'range') {
      if (ev.template_entry_id) {
        // Si applica solo alla validità scelta; gli stati prima e dopo restano conservati.
        const entryId = ev.template_entry_id
        void (async () => {
          try {
            for (const range of targetRanges) {
              await deleteTpl.mutateAsync({ id: entryId, ...range })
            }
          } catch {
            // Come per aggiungere e togliere ore, la settimana mostrata resta quella salvata sul server.
          }
        })()
      } else if (ev.override_id) {
        deleteOv.mutate(ev.override_id)
      }
    }
  }

  // Modifica di un'ora: si crea la versione nuova e poi si toglie la vecchia, così un errore a metà
  // non fa sparire l'ora.
  async function handleEditEvent(ev: CalendarEventView, data: EventFormValues) {
    if (!week || outsideRange) return
    const unchanged =
      data.materia === ev.materia &&
      data.startTime === ev.start_time &&
      data.endTime === ev.end_time &&
      (data.docente ?? '') === (ev.docente ?? '')
    if (unchanged) return
    const fields = {
      start_time: data.startTime,
      end_time: data.endTime,
      materia: data.materia,
      docente: data.docente,
    }
    try {
      if ((editing === 'tpl' || editing === 'range') && ev.template_entry_id) {
        // La nuova ora vale nelle date scelte, ma solo dove valeva la vecchia; poi si toglie
        // la versione precedente.
        const old = templateQuery.data?.find(t => t.id === ev.template_entry_id)
        for (const range of targetRanges) {
          const from = old?.valid_from && old.valid_from > range.from ? old.valid_from : range.from
          const ends = [range.to, old?.valid_to].filter((d): d is string => !!d).sort()
          const to = ends[0]
          if (to && to <= from) continue
          await createTpl.mutateAsync({
            ...fields,
            day_of_week: ev.day_of_week,
            valid_from: from,
            ...(to ? { valid_to: to } : {}),
          })
          await deleteTpl.mutateAsync({ id: ev.template_entry_id, ...range })
        }
      } else if (ev.template_entry_id) {
        // Solo questa settimana: una modifica puntuale dell'ora della settimana tipo, che
        // sostituisce quella eventualmente già presente per lo stesso giorno.
        await createOv.mutateAsync({
          ...fields,
          date: ev.date,
          action: 'modified',
          template_entry_id: ev.template_entry_id,
        })
        if (ev.override_id) await deleteOv.mutateAsync(ev.override_id)
      } else if (ev.override_id) {
        // Ora aggiunta solo per questa settimana: si sostituisce con una nuova aggiunta.
        await createOv.mutateAsync({ ...fields, date: ev.date, action: 'added' })
        await deleteOv.mutateAsync(ev.override_id)
      }
    } catch {
      // Come per aggiungere e togliere ore, l'errore non ha un avviso dedicato: la settimana
      // mostrata resta quella salvata sul server.
    }
  }

  function openRange(event: React.MouseEvent<HTMLButtonElement>) {
    closeAllPopups()
    const rect = event.currentTarget.getBoundingClientRect()
    setRangeAnchor({ x: rect.left, y: rect.bottom, width: rect.width, height: rect.height })
  }

  function beginEditing(mode: 'week' | 'tpl') {
    closeAllPopups()
    setEditing(mode)
    setRangeEdit([])
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {settingsOpen && <CalendarSettingsPanel onClose={() => setSettingsOpen(false)} />}
      {/* Header barra calendario */}
      <header className="relative flex h-(--header-height) shrink-0 items-center gap-1 border-b border-border px-3 sm:px-4 max-[540px]:h-auto max-[540px]:flex-wrap max-[540px]:justify-center max-[540px]:py-1">
        <h1 className="mr-2 text-base font-semibold max-md:sr-only">Calendario</h1>

        <div className="contents max-[540px]:flex max-[540px]:basis-full max-[540px]:items-center max-[540px]:gap-1">
          <IconButton
            label={annual ? 'Anno precedente' : dayMode ? 'Giorno precedente' : 'Settimana precedente'}
            icon={ChevronLeft}
            side="bottom"
            onClick={handlePrev}
          />

          <div className="min-w-[130px] sm:min-w-[160px] text-center max-md:min-w-0 max-md:flex-1">
            <span data-testid="calendar-week-label" className="block truncate font-mono text-sm font-semibold text-foreground max-md:text-[11px]">
              {annual ? `${year}/${String(year + 1).slice(-2)}` : weekLabel || 'Caricamento…'}
            </span>
            {editing === 'range' && rangeEdit.length > 0 && <button type="button" onClick={openRange}
              className="mx-auto block max-w-full truncate rounded-full bg-muted px-2 text-[10px]" aria-label="Cambia intervallo di settimane">
              {weekRangesLabel(rangeEdit)}
            </button>}
          </div>

          <IconButton
            label={annual ? 'Anno successivo' : dayMode ? 'Giorno successivo' : 'Settimana successiva'}
            icon={ChevronRight}
            side="bottom"
            onClick={handleNext}
          />
        </div>

        <IconButton ref={todayButton} label="Oggi" icon={CalendarIcon} side="bottom" onClick={handleToday} />
        <IconButton label="Vai alla settimana" icon={CalendarSearch} onClick={event => {
          closeAllPopups()
          const rect = event.currentTarget.getBoundingClientRect()
          setJumpAnchor({ x: rect.left, y: rect.bottom, width: rect.width, height: rect.height })
        }} />

        <div className="flex-1 max-md:hidden" />

        {/* Bottone ⓘ Riepilogo settimana */}
        <IconButton
          label="Riepilogo della settimana"
          icon={Info}
          side="bottom"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            setInfoAnchor({
              x: rect.left,
              y: rect.bottom,
              width: rect.width,
              height: rect.height,
            })
          }}
        />

        <div ref={pencil} className={`flex items-center rounded-lg focus-within:bg-muted ${editing || menuOpen || multiple ? 'bg-muted' : 'hover:bg-muted'}`}>
          {!(hover && (menuOpen || editing || multiple)) && (
            <IconButton
              label={menuOpen ? 'Fatto' : 'Modifica orario'}
              icon={menuOpen ? Check : Pencil}
              aria-expanded={menuOpen}
              onClick={() => {
                if (menuOpen) {
                  closeAllPopups(); setEditing(null); setRangeEdit([]); setMultiple(false); setMenuOpen(false)
                } else {
                  setMenuOpen(true)
                }
              }}
            />
          )}
          <div className={`${menuOpen || (hover && (editing || multiple)) ? 'flex' : 'hidden'} items-center gap-0.5 ${hover ? '' : 'absolute right-3 top-full z-50 mt-1 rounded-lg border bg-card p-1 shadow-panel'}`}>
            <CalendarClipboardActions week={week} yearWeeks={yearQuery.data ?? []} selected={selectedInYear} annual={annual} />
            {annual ? <IconButton icon={ListChecks} label="Seleziona più settimane" active={multiple} onClick={() => { setMultiple(value => !value); setMenuOpen(true) }} /> : <>
              <IconButton label="Modifica la settimana tipo in un intervallo di settimane" icon={CalendarDays} active={editing === 'range'} onClick={openRange} />
              <IconButton label="Modifica la settimana tipo, da questa settimana in poi" icon={CalendarSync} active={editing === 'tpl'} onClick={() => beginEditing('tpl')} />
              <IconButton label="Modifica solo questa settimana" icon={CalendarRange} active={editing === 'week'} onClick={() => beginEditing('week')} />
            </>}
            {hover && (editing || multiple || menuOpen) && <IconButton label="Fatto" icon={Check} onClick={() => {
              closeAllPopups(); setEditing(null); setRangeEdit([]); setMultiple(false); setMenuOpen(false)
            }} />}
          </div>
        </div>

        {/* Selettore della vista del calendario */}
        {isPhone ? (
          <IconButton label={annual ? 'Giorno' : 'Anno'} icon={annual ? Rows3 : LayoutGrid}
            onClick={() => setView(annual ? 'day' : 'year')} />
        ) : (
          <div className="ml-2 flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
            {!narrowWeek && (
              <IconButton
                label="Settimana"
                icon={Columns2}
                side="bottom"
                active={calendarView === 'week'}
                onClick={() => setView('week')}
              />
            )}
            <IconButton
              label="Giorno"
              icon={Rows3}
              side="bottom"
              active={dayMode}
              onClick={() => setView('day')}
            />
            <IconButton label="Anno" icon={LayoutGrid} active={annual} onClick={() => { if (!annual) setView('year') }} />
          </div>
        )}
        <ScreenSettingsButton label="Impostazioni del calendario" open={settingsOpen} onToggle={() => { closeAllPopups(); setSettingsOpen(!settingsOpen) }} testId="calendar-settings-btn" />
      </header>

      {outsideRange && <div className="border-b px-4 py-1 text-xs text-muted-foreground" role="status">Fuori dall'intervallo scelto</div>}
      {/* Corpo del calendario */}
      {calendarQuery.isError && (
        <Alert tone="danger" className="m-4 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <span>Errore nel caricamento del calendario. {errorMessage(calendarQuery.error)}</span>
          <Button variant="outline" onClick={() => void calendarQuery.refetch()} disabled={calendarQuery.isFetching}>
            Riprova
          </Button>
        </Alert>
      )}
      <div className="rt-screen-body flex flex-1 min-h-0 overflow-auto">
        {!calendarQuery.data && !calendarQuery.isError && (
          <div role="status" className="w-full">
            <p className="px-4 pt-4 text-sm text-muted-foreground">Caricamento calendario…</p>
            <div aria-hidden className={calendarYearGridClass}>
              {[0, 1, 2].map((group) => (
                <div key={group} className="flex flex-col gap-1">
                  <div className="mb-2 h-5 w-28 rounded bg-muted" />
                  {[0, 1, 2, 3].map((row) => <div key={row} className="h-[24px] rounded bg-muted/60 max-md:h-(--control-size)" />)}
                </div>
              ))}
            </div>
          </div>
        )}
        {annual && yearQuery.data && (
          <CalendarYearView weeks={yearQuery.data} visibleDays={visibleDays} selected={selectedInYear} onSelect={monday => {
            setSelectedWeeks(current => multiple ? current.includes(monday) ? current.filter(w => w !== monday) : [...current, monday] : current.length === 1 && current[0] === monday ? [] : [monday])
          }} onOpen={monday => { setCurrentDate(monday); setView('week'); setMultiple(false) }} />
        )}

        {week && !dayMode && !annual && (
          <CalendarWeekGrid
            days={days}
            start={options.start}
            end={options.end}
            showTeacher={options.teacher}
            editing={gridEditing}
            readOnly={outsideRange}
            selectedEventKey={activeEvent?.event.key ?? null}
            onOpenEvent={(event, anchor) => {
              if (outsideRange) return
              closeAllPopups()
              setActiveEvent({ event, anchor })
            }}
            onOpenDayMenu={(day, anchor, trigger) => {
              if (outsideRange) return
              closeAllPopups()
              setActiveDayMenu({ day, anchor, trigger })
            }}
            onOpenAdd={(day, hour, anchor) => {
              closeAllPopups()
              setAddSlot({ day, hour, anchor })
            }}
            onRemoveEvent={handleRemoveEvent}
            onEditEvent={(event, anchor) => {
              closeAllPopups()
              setEditSlot({ event, anchor })
            }}
          />
        )}

        {week && dayMode && !annual && (
          <CalendarDayList
            days={days}
            showTeacher={options.teacher}
            selectedDayIndex={selectedDayIndex}
            readOnly={outsideRange}
            onPrepareLessons={!editing && day?.events?.some(event => !eventUnavailable(event)) ? trigger => prepareLessons(day.date, trigger) : undefined}
            onSelectDayIndex={(i) => {
              closeAllPopups()
              if (days[i]) setCurrentDate(days[i].date)
            }}
            onOpenEvent={(event, anchor) => {
              if (outsideRange) return
              closeAllPopups()
              setActiveEvent({ event, anchor })
            }}
          />
        )}
      </div>

      {/* Popups */}
      {jumpAnchor && <WeekRangePopup navigate anchor={jumpAnchor} currentDate={currentDate} entries={templateQuery.data ?? []}
        onClose={() => setJumpAnchor(null)} onConfirm={range => { closeAllPopups(); setCurrentDate(range.from); if (annual) setView('week') }} />}

      {rangeAnchor && <WeekRangePopup anchor={rangeAnchor} currentDate={currentDate} entries={templateQuery.data ?? []} initial={rangeEdit}
        onClose={() => setRangeAnchor(null)} onConfirm={ranges => {
          closeAllPopups(); setRangeEdit(ranges); setEditing('range'); setCurrentDate(ranges[0].from)
        }} />}

      {activeEvent && (
        <EventPopup
          event={activeEvent.event}
          anchor={activeEvent.anchor}
          onClose={() => setActiveEvent(null)}
          onStatusChange={(status) => {
            setEntryStateMutation.mutate({
              date: activeEvent.event.date,
              entry_key: activeEvent.event.key,
              status: status as CalendarEntryStateSet['status'],
              template_entry_id: activeEvent.event.template_entry_id ?? undefined,
              override_id: activeEvent.event.override_id ?? undefined,
            })
          }}
          onNoteSave={(note) => {
            setEntryStateMutation.mutate({
              date: activeEvent.event.date,
              entry_key: activeEvent.event.key,
              note,
              template_entry_id: activeEvent.event.template_entry_id ?? undefined,
              override_id: activeEvent.event.override_id ?? undefined,
            })
          }}
          onLinkLesson={(lessonId) => {
            linkLessonMutation.mutate({
              date: activeEvent.event.date,
              entry_key: activeEvent.event.key,
              lesson_id: lessonId,
              template_entry_id: activeEvent.event.template_entry_id ?? undefined,
              override_id: activeEvent.event.override_id ?? undefined,
            })
          }}
        />
      )}

      {activeDayMenu && (
        <DayMenuPopup
          day={activeDayMenu.day}
          anchor={activeDayMenu.anchor}
          onClose={() => setActiveDayMenu(null)}
          onPrepareLessons={!editing && activeDayMenu.day.events?.some(event => !eventUnavailable(event))
            ? () => prepareLessons(activeDayMenu.day.date, activeDayMenu.trigger) : undefined}
          onSetDayState={(status) => {
            setDayStateMutation.mutate({
              date: activeDayMenu.day.date,
              status: status as CalendarDayStateSet['status'],
            })
          }}
        />
      )}
      {prepareDate && (
        <Suspense fallback={<p role="status" className="px-4 py-2 text-sm">Caricamento…</p>}>
          <PrepareLessonsDialog date={prepareDate} onClose={() => setPrepareDate(null)} />
        </Suspense>
      )}

      {infoAnchor && week && (
        <WeekInfoPopup
          onPeriodStart={date => periodStart.mutate(date)}
          periodError={periodStart.isError ? errorMessage(periodStart.error) : undefined}
          weekLabel={weekLabel ?? week.label}
          weekStart={week.start_date}
          weekNumber={week.week_number}
          summary={week.summary}
          anchor={infoAnchor}
          onClose={() => setInfoAnchor(null)}
        />
      )}

      {addSlot && editing && week && !outsideRange && (
        <AddEventPopup
          scope={editing}
          rangeLabel={rangeEdit.length ? weekRangesLabel(rangeEdit) : undefined}
          weekNumber={week.week_number}
          defaultStartTime={`${String(Math.floor(addSlot.hour)).padStart(2, '0')}:${String(
            Math.round((addSlot.hour - Math.floor(addSlot.hour)) * 60),
          ).padStart(2, '0')}`}
          anchor={addSlot.anchor}
          onClose={() => setAddSlot(null)}
          onAdd={({ materia, startTime, endTime, docente }) => {
            if (editing === 'week') {
              createOv.mutate({
                date: addSlot.day.date,
                action: 'added',
                start_time: startTime,
                end_time: endTime,
                materia,
                docente,
              })
            } else if (editing === 'tpl' || editing === 'range') {
              void (async () => {
                try {
                  for (const range of targetRanges) {
                    await createTpl.mutateAsync({
                      day_of_week: addSlot.day.day_of_week,
                      start_time: startTime,
                      end_time: endTime,
                      materia,
                      docente,
                      valid_from: range.from,
                      ...(range.to ? { valid_to: range.to } : {}),
                    })
                  }
                } catch {
                  // Come per aggiungere e togliere ore, la settimana mostrata resta quella salvata sul server.
                }
              })()
            }
          }}
        />
      )}

      {editSlot && editing && week && !outsideRange && (
        <AddEventPopup
          key={`${editSlot.event.date}-${editSlot.event.key}`}
          scope={editing}
          rangeLabel={rangeEdit.length ? weekRangesLabel(rangeEdit) : undefined}
          weekNumber={week.week_number}
          initial={{
            materia: editSlot.event.materia,
            startTime: editSlot.event.start_time,
            endTime: editSlot.event.end_time,
            docente: editSlot.event.docente ?? undefined,
          }}
          anchor={editSlot.anchor}
          onClose={() => setEditSlot(null)}
          onAdd={(data) => void handleEditEvent(editSlot.event, data)}
        />
      )}
    </div>
  )
}
