import { expect, it } from 'vitest'

import { hoursOnWeekday, normalizeCalendarDays, shiftVisibleDay } from './calendarDays'

it('salta i giorni nascosti andando avanti e indietro', () => {
  const lunVen = [0, 1, 2, 3, 4]
  expect(shiftVisibleDay('2027-01-01', 1, lunVen)).toBe('2027-01-04') // ven → lun
  expect(shiftVisibleDay('2027-01-04', -1, lunVen)).toBe('2027-01-01') // lun → ven
  expect(shiftVisibleDay('2027-01-01', 1, [0, 1, 2, 3, 4, 5, 6])).toBe('2027-01-02') // ven → sab
})

it('tiene almeno un giorno e l’ordine da lunedì', () => {
  expect(normalizeCalendarDays([])).toEqual([0, 1, 2, 3, 4])
  expect(normalizeCalendarDays([6, 0, 9])).toEqual([0, 6])
  expect(normalizeCalendarDays('x')).toEqual([0, 1, 2, 3, 4])
})

it('conta le ore di un giorno tra settimana tipo e ore aggiunte in una data', () => {
  const schedule = {
    template: [{ day_of_week: 2 }, { day_of_week: 0 }],
    overrides: [{ date: '2026-12-30', action: 'added' }, { date: '2026-12-30', action: 'removed' }, { date: '2026-12-31', action: 'added' }],
  }
  expect(hoursOnWeekday(schedule, 2)).toBe(2) // mercoledì: una tipo + una aggiunta il 30/12
  expect(hoursOnWeekday(schedule, 5)).toBe(0)
})
