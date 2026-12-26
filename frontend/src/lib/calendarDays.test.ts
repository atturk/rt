import { expect, it } from 'vitest'

import { normalizeCalendarDays, shiftVisibleDay } from './calendarDays'

it('salta i giorni nascosti andando avanti e indietro', () => {
  const lunVen = [0, 1, 2, 3, 4]
  expect(shiftVisibleDay('2027-01-01', 1, lunVen)).toBe('2027-01-04') // ven → lun
  expect(shiftVisibleDay('2027-01-04', -1, lunVen)).toBe('2027-01-01') // lun → ven
  expect(shiftVisibleDay('2027-01-01', 1, [0, 1, 2, 3, 4, 5, 6])).toBe('2027-01-02') // ven → sab
})

it('tiene almeno un giorno e l’ordine da lunedì', () => {
  expect(normalizeCalendarDays([])).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(normalizeCalendarDays([6, 0, 9])).toEqual([0, 6])
  expect(normalizeCalendarDays('x')).toEqual([0, 1, 2, 3, 4, 5, 6])
})
