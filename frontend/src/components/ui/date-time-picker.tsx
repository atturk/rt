import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { Button } from './button'
import { IconButton } from './icon-button'
import { pickerPanelClass, usePickerPopover } from './usePickerPopover'
import { cn } from '@/lib/utils'

type PickerFieldProps = {
  id?: string
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  required?: boolean
  invalid?: boolean
  className?: string
}

const longDate = new Intl.DateTimeFormat('it-IT', { dateStyle: 'full' })
const shortDate = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })
const monthTitle = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' })
const monthName = new Intl.DateTimeFormat('it-IT', { month: 'short' })
const weekdays = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']

function pad(value: number) {
  return String(value).padStart(2, '0')
}

function localDate(year: number, month: number, day: number) {
  const date = new Date(0)
  date.setFullYear(year, month, day)
  date.setHours(12, 0, 0, 0)
  return date
}

function isoDate(date: Date) {
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function parseDate(value: string) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())
  if (!iso && !local) return null
  const [year, month, day] = (iso ? iso.slice(1) : [local![3], local![2], local![1]]).map(Number)
  const date = localDate(year, month - 1, day)
  return year >= 1 && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
}

function addDays(date: Date, count: number) {
  return localDate(date.getFullYear(), date.getMonth(), date.getDate() + count)
}

function moveMonth(date: Date, amount: number) {
  const last = localDate(date.getFullYear(), date.getMonth() + amount + 1, 0).getDate()
  return localDate(date.getFullYear(), date.getMonth() + amount, Math.min(last, date.getDate()))
}

function parseTime(value: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  return hours < 24 && minutes < 60 ? { hours, minutes } : null
}

function usePickerText(value: string, onChange: (value: string) => void, parse: (raw: string) => string | null) {
  const [draft, setDraft] = useState<{ value: string; text: string } | null>(null)
  return {
    text: draft?.value === value ? draft.text : value,
    editing: draft?.value === value,
    change: (raw: string) => {
      const normalized = raw ? parse(raw) : ''
      if (normalized !== null) {
        setDraft(null)
        onChange(normalized)
      } else {
        setDraft({ value, text: raw })
      }
    },
    reset: () => setDraft(null),
  }
}

const fieldClass = 'relative flex h-(--control-size) min-w-0 items-center gap-1 rounded-md border border-input bg-card pl-2.5 pr-0.5 text-body focus-within:border-link focus-within:ring-2 focus-within:ring-ring/25'
const textClass = 'h-full w-full min-w-0 flex-1 border-0 bg-transparent p-0 text-inherit tabular-nums outline-none placeholder:text-muted-foreground'

export function DatePicker({ id, label, value, onChange, disabled, required, invalid, className, min, max }: PickerFieldProps & { min?: string; max?: string }) {
  const { root: popupRoot, panel: popupPanel, open: popupOpen, style: popupStyle, host: popupHost, id: popupId, setOpen: setPopupOpen, close: closePopup } = usePickerPopover()
  const dayRef = useRef<HTMLButtonElement>(null)
  const [cursor, setCursor] = useState(() => new Date())
  const [chooseMonth, setChooseMonth] = useState(false)
  const monthStart = localDate(cursor.getFullYear(), cursor.getMonth(), 1)
  const firstDay = addDays(monthStart, -((monthStart.getDay() + 6) % 7))
  const today = isoDate(new Date())
  const allowed = (iso: string) => (!min || iso >= min) && (!max || iso <= max) && !iso.startsWith('0000')
  const limit = (date: Date) => {
    const iso = isoDate(date)
    if (min && iso < min) return parseDate(min) ?? date
    if (max && iso > max) return parseDate(max) ?? date
    if (date.getFullYear() < 1) return localDate(1, 0, 1)
    if (date.getFullYear() > 9999) return localDate(9999, 11, 31)
    return date
  }
  const input = usePickerText(value, onChange, (raw) => {
    const date = parseDate(raw)
    const iso = date ? isoDate(date) : ''
    return date && allowed(iso) ? iso : null
  })
  const displayed = parseDate(value)
  const localized = displayed && !input.editing ? shortDate.format(displayed) : ''

  useLayoutEffect(() => {
    if (popupOpen && !chooseMonth && popupStyle.visibility !== 'hidden') dayRef.current?.focus({ preventScroll: true })
  }, [popupOpen, popupStyle.visibility, cursor, chooseMonth])

  function show() {
    setCursor(limit(parseDate(value) ?? new Date()))
    setChooseMonth(false)
    setPopupOpen(true)
  }

  function apply(next: string) {
    onChange(next)
    input.reset()
    closePopup(true)
  }

  function move(amount: number) {
    setCursor(previous => limit(moveMonth(previous, amount)))
  }

  function onGridKey(event: KeyboardEvent) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    const weekday = (cursor.getDay() + 6) % 7
    if (event.key in offsets) setCursor(limit(addDays(cursor, offsets[event.key])))
    else if (event.key === 'Home' || event.key === 'End') setCursor(limit(addDays(cursor, event.key === 'Home' ? -weekday : 6 - weekday)))
    else if (event.key === 'PageUp' || event.key === 'PageDown') move((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1))
    else return
    event.preventDefault()
  }

  return (
    <div ref={popupRoot} className={cn(fieldClass, disabled && 'opacity-60', invalid && 'border-danger', className)}>
      <div className="relative flex h-full min-w-0 flex-1 items-center">
        <input id={id} type="text" aria-label={label} aria-invalid={invalid || undefined}
          required={required} disabled={disabled} autoComplete="off" placeholder="gg/mm/aaaa"
          className={cn(textClass, 'peer', localized && 'text-transparent focus:text-foreground')}
          value={input.text}
          onChange={event => input.change(event.target.value)} onBlur={input.reset}
          onKeyDown={event => {
            if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); show() }
          }} />
        {localized && (
          <span aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 truncate tabular-nums peer-focus:invisible">{localized}</span>
        )}
      </div>
      <IconButton data-menu-anchor="" label={`Scegli ${label.toLocaleLowerCase('it')}`} icon={CalendarDays}
        className="size-8 min-w-8 max-md:size-10 max-md:min-w-10"
        disabled={disabled} active={popupOpen} aria-haspopup="dialog" aria-expanded={popupOpen}
        aria-controls={popupOpen ? popupId : undefined} onClick={() => popupOpen ? closePopup(true) : show()} />
      {popupOpen && createPortal(
        <div ref={popupPanel} id={popupId} role="dialog" aria-label="Calendario"
          className={cn(pickerPanelClass, 'w-[19rem] p-2.5')} style={popupStyle}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePopup(true) }
          }}>
          <div className="mb-1.5 flex items-center justify-between gap-1">
            <IconButton icon={ChevronLeft} label={chooseMonth ? 'Anno precedente' : 'Mese precedente'} onClick={() => move(chooseMonth ? -12 : -1)} />
            <Button variant="ghost" size="sm" className="min-w-0 gap-1 px-2 font-semibold" aria-expanded={chooseMonth}
              onClick={() => setChooseMonth(!chooseMonth)}>
              {chooseMonth ? cursor.getFullYear() : monthTitle.format(cursor)}
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
            </Button>
            <IconButton icon={ChevronRight} label={chooseMonth ? 'Anno successivo' : 'Mese successivo'} onClick={() => move(chooseMonth ? 12 : 1)} />
          </div>
          {chooseMonth ? (
            <div className="grid grid-cols-3 gap-1" role="group" aria-label="Mesi">
              {Array.from({ length: 12 }, (_, month) => (
                <Button key={month} size="sm" variant="ghost"
                  className={month === cursor.getMonth() ? 'bg-accent text-accent-foreground' : undefined}
                  onClick={() => {
                    setCursor(limit(localDate(cursor.getFullYear(), month, 1)))
                    setChooseMonth(false)
                  }}>
                  {monthName.format(localDate(cursor.getFullYear(), month, 1))}
                </Button>
              ))}
            </div>
          ) : (
            <div role="grid" aria-label={monthTitle.format(cursor)} onKeyDown={onGridKey}>
              <div role="row" className="grid grid-cols-7">
                {weekdays.map(day => <span key={day} role="columnheader" className="py-1 text-center text-meta text-muted-foreground">{day}</span>)}
              </div>
              {Array.from({ length: 6 }, (_, week) => (
                <div key={week} role="row" className="grid grid-cols-7 gap-px">
                  {Array.from({ length: 7 }, (_, index) => {
                    const day = addDays(firstDay, week * 7 + index)
                    const iso = isoDate(day)
                    const selected = iso === value
                    const focused = iso === isoDate(cursor)
                    return (
                      <div key={iso} role="gridcell" aria-selected={selected}>
                        <button type="button" ref={focused ? dayRef : undefined} tabIndex={focused ? 0 : -1}
                          aria-label={longDate.format(day)} aria-current={iso === today ? 'date' : undefined}
                          disabled={!allowed(iso)} onClick={() => apply(iso)}
                          className={cn('flex h-9 w-full items-center justify-center rounded-md text-sm tabular-nums focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-30',
                            selected ? 'bg-primary font-semibold text-primary-foreground' : 'hover:bg-muted',
                            !selected && day.getMonth() !== cursor.getMonth() && 'text-muted-foreground',
                            !selected && iso === today && 'font-semibold text-link',
                          )}>{day.getDate()}</button>
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
          <div className="mt-2 flex justify-between gap-2 border-t pt-2">
            <Button size="sm" variant="ghost" disabled={required || !value} onClick={() => apply('')}>Cancella</Button>
            <Button size="sm" variant="ghost" disabled={!allowed(today)} onClick={() => apply(today)}>Oggi</Button>
          </div>
        </div>,
        popupHost,
      )}
    </div>
  )
}

function TimeColumn({ label, count, value, onChange }: { label: string; count: number; value: number; onChange: (value: number) => void }) {
  const labelId = useId()
  const selected = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    selected.current?.scrollIntoView?.({ block: 'nearest' })
  }, [value])

  return (
    <div className="min-w-0 flex-1">
      <p id={labelId} className="px-2 pb-1 text-meta font-medium text-muted-foreground">{label}</p>
      <div role="group" aria-labelledby={labelId} className="max-h-40 space-y-0.5 overflow-y-auto overscroll-contain rounded-md border p-1"
        onKeyDown={event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          onChange((value + (event.key === 'ArrowUp' ? -1 : 1) + count) % count)
          requestAnimationFrame(() => selected.current?.focus({ preventScroll: true }))
        }}>
        {Array.from({ length: count }, (_, option) => (
          <button key={option} type="button" ref={option === value ? selected : undefined}
            tabIndex={option === value ? 0 : -1} aria-pressed={option === value} onClick={() => onChange(option)}
            className={cn('h-8 w-full rounded-md text-sm tabular-nums focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              option === value ? 'bg-accent font-semibold text-accent-foreground' : 'hover:bg-muted',
            )}>{pad(option)}</button>
        ))}
      </div>
    </div>
  )
}

export function TimePicker({ id, label, value, onChange, disabled, required, invalid, className }: PickerFieldProps) {
  const { root: popupRoot, panel: popupPanel, open: popupOpen, style: popupStyle, host: popupHost, id: popupId, setOpen: setPopupOpen, close: closePopup } = usePickerPopover()
  const [time, setTime] = useState({ hours: 0, minutes: 0 })
  const confirm = useRef<HTMLButtonElement>(null)
  const input = usePickerText(value, onChange, (raw) => {
    const parsed = parseTime(raw)
    return parsed ? `${pad(parsed.hours)}:${pad(parsed.minutes)}` : null
  })

  useLayoutEffect(() => {
    if (popupOpen && popupStyle.visibility !== 'hidden') confirm.current?.focus({ preventScroll: true })
  }, [popupOpen, popupStyle.visibility])

  function show() {
    const now = new Date()
    setTime(parseTime(value) ?? { hours: now.getHours(), minutes: now.getMinutes() })
    setPopupOpen(true)
  }

  function apply(next: string) {
    onChange(next)
    input.reset()
    closePopup(true)
  }

  return (
    <div ref={popupRoot} className={cn(fieldClass, disabled && 'opacity-60', invalid && 'border-danger', className)}>
      <input id={id} type="text" aria-label={label} aria-invalid={invalid || undefined} required={required}
        disabled={disabled} autoComplete="off" placeholder="hh:mm" className={textClass}
        value={input.text} onChange={event => input.change(event.target.value)} onBlur={input.reset}
        onKeyDown={event => {
          if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); show() }
        }} />
      <IconButton data-menu-anchor="" label={`Scegli ${label.toLocaleLowerCase('it')}`} icon={Clock}
        className="size-8 min-w-8 max-md:size-10 max-md:min-w-10"
        disabled={disabled} active={popupOpen} aria-haspopup="dialog" aria-expanded={popupOpen}
        aria-controls={popupOpen ? popupId : undefined} onClick={() => popupOpen ? closePopup(true) : show()} />
      {popupOpen && createPortal(
        <div ref={popupPanel} id={popupId} role="dialog" aria-label="Selettore orario" style={popupStyle}
          className={cn(pickerPanelClass, 'w-52 p-2.5')}
          onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closePopup(true) }
          }}>
          <div className="flex gap-2">
            <TimeColumn label="Ore" count={24} value={time.hours} onChange={hours => setTime(previous => ({ ...previous, hours }))} />
            <TimeColumn label="Minuti" count={60} value={time.minutes} onChange={minutes => setTime(previous => ({ ...previous, minutes }))} />
          </div>
          <div className="mt-2 flex justify-between gap-2 border-t pt-2">
            <Button size="sm" variant="ghost" disabled={required || !value} onClick={() => apply('')}>Cancella</Button>
            <Button ref={confirm} size="sm" onClick={() => apply(`${pad(time.hours)}:${pad(time.minutes)}`)}>Applica</Button>
          </div>
        </div>,
        popupHost,
      )}
    </div>
  )
}
