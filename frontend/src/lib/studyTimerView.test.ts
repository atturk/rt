import { expect, it } from 'vitest'

import { changeTimerView, timerBarHeight, timerDigits, type TimerView } from './studyTimerView'

const BASE: TimerView = { height: 100, digits: true, place: 'bar' }

it('sotto il limite i numeri passano al pulsante e rialzando la barra non tornano da soli', () => {
  const low = changeTimerView(BASE, { height: 55 })
  expect(timerDigits(low)).toBe('button')
  expect(timerDigits(changeTimerView(low, { place: 'bar' }))).toBe('button')
  const high = changeTimerView(low, { height: 125 })
  expect(timerDigits(high)).toBe('button')
  expect(timerDigits(changeTimerView(high, { place: 'bar' }))).toBe('bar')
})

it('numeri spenti: nessun posto; a zero la barra sparisce, oggi è alta 20 px e al massimo 25', () => {
  expect(timerDigits(changeTimerView(BASE, { digits: false }))).toBeNull()
  expect([0, 5, 60, 100, 125].map(height => timerBarHeight({ ...BASE, height }))).toEqual([0, 2, 12, 20, 25])
})
