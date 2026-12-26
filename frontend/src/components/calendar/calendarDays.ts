import { usePreference } from '@/lib/preferences'

// Giorni mostrati nel calendario: 0 = lunedì … 6 = domenica, come day_of_week del server.
export const CALENDAR_DAYS_PREF = 'calendar.days'
export const ALL_CALENDAR_DAYS = [0, 1, 2, 3, 4, 5, 6] as const
export const CALENDAR_DAY_SHORT = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'] as const
export const CALENDAR_DAY_LONG = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'] as const
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre']

/** Valori non validi o elenco vuoto: tutta la settimana. */
export function normalizeCalendarDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [...ALL_CALENDAR_DAYS]
  const days = [...new Set(value.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
  return days.length ? days : [...ALL_CALENDAR_DAYS]
}

export function useCalendarDays(): [number[], (days: number[]) => void] {
  const [value, setValue] = usePreference<number[]>(CALENDAR_DAYS_PREF, [...ALL_CALENDAR_DAYS])
  const days = normalizeCalendarDays(value)
  // Tutta la settimana è il valore predefinito: non serve salvarlo.
  const save = (next: number[]) => {
    const clean = normalizeCalendarDays(next)
    setValue(clean.length === ALL_CALENDAR_DAYS.length ? undefined : clean)
  }
  return [days, save]
}

/** Giorno della settimana (0 = lunedì) di una data ISO. */
export function isoWeekday(iso: string): number {
  return (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7
}

/** Etichetta come quella del server, ma dal primo all'ultimo giorno mostrato. */
export function visibleWeekLabel(dates: string[]): string {
  if (!dates.length) return ''
  const first = new Date(`${dates[0]}T00:00:00Z`), last = new Date(`${dates[dates.length - 1]}T00:00:00Z`)
  const [d1, m1, d2, m2] = [first.getUTCDate(), first.getUTCMonth(), last.getUTCDate(), last.getUTCMonth()]
  if (dates.length === 1) return `${d1} ${MESI[m1]}`
  return m1 === m2 ? `${d1}–${d2} ${MESI[m1]}` : `${d1} ${MESI[m1]} – ${d2} ${MESI[m2]}`
}

/** Un giorno avanti o indietro saltando quelli nascosti. */
export function shiftVisibleDay(iso: string, step: 1 | -1, days: readonly number[]): string {
  const date = new Date(`${iso}T00:00:00Z`)
  for (let i = 0; i < 7; i++) {
    date.setUTCDate(date.getUTCDate() + step)
    if (days.includes((date.getUTCDay() + 6) % 7)) break
  }
  return date.toISOString().slice(0, 10)
}
