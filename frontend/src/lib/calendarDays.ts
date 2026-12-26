import { usePreference } from '@/lib/preferences'

/** Giorni della settimana mostrati nel calendario (0 = lunedì … 6 = domenica). */
export const ALL_CALENDAR_DAYS = [0, 1, 2, 3, 4, 5, 6] as const
export const CALENDAR_DAY_LETTERS = ['L', 'M', 'M', 'G', 'V', 'S', 'D'] as const
export const CALENDAR_DAY_NAMES = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'] as const

export function normalizeCalendarDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [...ALL_CALENDAR_DAYS]
  const days = ALL_CALENDAR_DAYS.filter(day => value.includes(day))
  return days.length ? days : [...ALL_CALENDAR_DAYS]
}

export function useCalendarDays(): [number[], (days: number[]) => void] {
  const [value, setValue] = usePreference<number[]>('calendar.giorni', [...ALL_CALENDAR_DAYS])
  return [normalizeCalendarDays(value), days => setValue(normalizeCalendarDays(days))]
}

/** Giorno dopo/prima saltando quelli nascosti (data ISO locale AAAA-MM-GG). */
export function shiftVisibleDay(isoDate: string, step: 1 | -1, visible: readonly number[]): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  for (let i = 0; i < 7; i++) {
    date.setDate(date.getDate() + step)
    if (visible.includes((date.getDay() + 6) % 7)) break
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
