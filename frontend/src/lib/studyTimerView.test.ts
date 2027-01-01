import { expect, it } from 'vitest'

import { changeTimerView, timerBarHeight, timerDigits, type TimerView } from './studyTimerView'

const BASE: TimerView = { height: 100, digits: true, place: 'bar', icon: true, tint: true }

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

it('senza icona i numeri stanno solo nella barra, e con la barra bassa da nessuna parte', () => {
  const noIcon = changeTimerView({ ...BASE, place: 'button' }, { icon: false })
  expect(timerDigits(noIcon)).toBe('bar')
  expect(timerDigits(changeTimerView(noIcon, { icon: true }))).toBe('bar')
  const low = changeTimerView(noIcon, { height: 40 })
  expect(timerDigits(low)).toBeNull()
  expect(timerDigits(changeTimerView(low, { height: 100 }))).toBe('bar')
  expect(timerDigits(changeTimerView(low, { icon: true }))).toBe('button')
})
