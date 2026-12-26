import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { CalendarPage } from '@/routes/calendar'
import { SubjectsCalendarSection } from '@/components/settings/subjects'
import { type CalendarWeekView } from '@/api/calendar'
import { normalizeCalendarDays, shiftVisibleDay, visibleWeekLabel } from './calendarDays'

const mocks = vi.hoisted(() => ({ currentDate: '' }))
const NAMES = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']
const week = {
  start_date: '2026-12-28', week_number: '53', label: '28 dicembre – 3 gennaio', end_date: '2027-01-03',
  days: NAMES.map((day_name, i) => {
    const date = new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10)
    return { date, day_of_week: i, day_name, day_number: Number(date.slice(8)), month_name: '', is_today: false, status: '', events: [] }
  }),
  summary: { is_period_start: false, hours_total: 0, recorded_count: 0, skip_count: 0, modified_hours_count: 0 },
} satisfies CalendarWeekView
vi.mock('@/api/calendar', async original => {
  const actual = await original<typeof import('@/api/calendar')>()
  const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn() })
  return { ...actual, useCalendarWeek: (date: string) => { mocks.currentDate = date; return { data: week } },
    useCalendarYear: () => ({ data: [] }), useCalendarTemplate: () => ({ data: [] }),
    useCreateOverride: mutation, useDeleteOverride: mutation, useCreateTemplateEntry: mutation, useDeleteTemplateEntry: mutation,
    useSetDayState: mutation, useSetEntryState: mutation, useLinkLesson: mutation,
    usePasteCalendar: () => ({ mutateAsync: vi.fn(), isPending: false }),
  }
})
vi.mock('./CalendarScheduleSettings', () => ({ CalendarScheduleSettings: () => null }))
vi.mock('@/components/settings/CalendarScheduleSettings', () => ({ CalendarScheduleSettings: () => null }))
vi.mock('@/api/subjects', () => ({
  useSubjects: () => ({ data: [] }), useSubjectTeachers: () => ({ data: [] }),
  useCreateSubject: () => ({ mutate: vi.fn(), isPending: false }), useDeleteSubject: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/lib/preferences', async original => {
  const actual = await original<typeof import('@/lib/preferences')>()
  const { useState } = await import('react')
  return { ...actual, usePreference: <T,>(name: string, fallback: T) => {
    const [value, setValue] = useState<T>(() => JSON.parse(localStorage.getItem(`rt-pref:${name}`) ?? 'null') ?? fallback)
    return [value, (next: T | undefined) => {
      if (next === undefined) localStorage.removeItem(`rt-pref:${name}`)
      else localStorage.setItem(`rt-pref:${name}`, JSON.stringify(next))
      setValue(next ?? fallback)
    }]
  } }
})

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
beforeEach(() => { localStorage.clear(); sessionStorage.clear() })

it('normalizza i giorni: validi, ordinati, mai vuoti', () => {
  expect(normalizeCalendarDays([4, 0, 0, 9, 2])).toEqual([0, 2, 4])
  expect(normalizeCalendarDays([])).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(normalizeCalendarDays('x')).toEqual([0, 1, 2, 3, 4, 5, 6])
})

it('etichetta dal primo all\'ultimo giorno mostrato e passo che salta i giorni nascosti', () => {
  expect(visibleWeekLabel(['2026-12-28', '2027-01-01'])).toBe('28 dicembre – 1 gennaio')
  expect(visibleWeekLabel(['2026-10-12', '2026-10-18'])).toBe('12–18 ottobre')
  expect(shiftVisibleDay('2027-01-01', 1, [0, 1, 2, 3, 4])).toBe('2027-01-04')
  expect(shiftVisibleDay('2027-01-04', -1, [0, 1, 2, 3, 4])).toBe('2027-01-01')
  expect(shiftVisibleDay('2027-01-01', 1, [0, 1, 2, 3, 4, 5, 6])).toBe('2027-01-02')
})

it('senza preferenza il calendario mostra lun–dom', () => {
  wrap(<CalendarPage />)
  for (const name of NAMES) expect(screen.getAllByText(name).length).toBeGreaterThan(0)
  expect(screen.getByTestId('calendar-week-label')).toHaveTextContent('28 dicembre – 3 gennaio')
})

it('con sabato e domenica tolti mostra solo lun–ven, come prima', () => {
  localStorage.setItem('rt-pref:calendar.days', JSON.stringify([0, 1, 2, 3, 4]))
  wrap(<CalendarPage />)
  expect(screen.queryByText('Sab')).toBeNull()
  expect(screen.queryByText('Dom')).toBeNull()
  expect(screen.getAllByText('Ven').length).toBeGreaterThan(0)
  expect(screen.getByTestId('calendar-week-label')).toHaveTextContent('28 dicembre – 1 gennaio')
})

it('Impostazioni › Calendario: i giorni si accendono e si spengono, l\'ultimo non si toglie', () => {
  wrap(<SubjectsCalendarSection />)
  const group = within(screen.getByRole('group', { name: 'Giorni mostrati nel calendario' }))
  expect(group.getByRole('button', { name: 'Nascondi sabato' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(group.getByRole('button', { name: 'Nascondi sabato' }))
  fireEvent.click(group.getByRole('button', { name: 'Nascondi domenica' }))
  expect(JSON.parse(localStorage.getItem('rt-pref:calendar.days')!)).toEqual([0, 1, 2, 3, 4])
  expect(group.getByRole('button', { name: 'Mostra sabato' })).toHaveAttribute('aria-pressed', 'false')
  for (const day of ['martedì', 'mercoledì', 'giovedì', 'venerdì']) fireEvent.click(group.getByRole('button', { name: `Nascondi ${day}` }))
  expect(group.getByRole('button', { name: 'Nascondi lunedì' })).toBeDisabled()
})
