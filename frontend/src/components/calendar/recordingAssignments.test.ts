import { describe, expect, it } from 'vitest'

import type { CalendarEventView } from '@/api/calendar'
import { lessonFromAssignment, partsKey, planAssignments, type Recording } from './recordingAssignments'

const first: CalendarEventView = {
  key: 'tpl_1', date: '2026-11-09', day_of_week: 0,
  start_time: '09:00', end_time: '10:00', start_hour: 9, end_hour: 10,
  materia: 'Anatomia', docente: 'Rossi', status: 'nonseguita', is_modified: false, is_recorded: false,
}
const second: CalendarEventView = {
  ...first, key: 'tpl_2', start_time: '11:00', end_time: '12:00', start_hour: 11, end_hour: 12,
  materia: 'Fisica', docente: 'Neri',
}
const recording = (id: number, name: string, eventKey: string): Recording =>
  ({ id, file: new File([String(id)], name), eventKey })

describe('abbinamenti delle registrazioni', () => {
  it('conserva due registrazioni omonime se sono destinate a due lezioni distinte', () => {
    const a = recording(1, 'lezione.wav', first.key)
    const b = recording(2, 'lezione.wav', second.key)
    const plan = planAssignments([a, b], [first, second], new Set(), [])
    expect(plan.excluded).toEqual([])
    expect(plan.ready.map(assignment => lessonFromAssignment(assignment, false))).toMatchObject([
      { files: [a.file], date: first.date, calendar_date: first.date, calendar_entry_id: first.key, ora: '09:00', materia: 'Anatomia', docente: 'Rossi' },
      { files: [b.file], date: second.date, calendar_entry_id: second.key, ora: '11:00', materia: 'Fisica', docente: 'Neri' },
    ])
    expect(plan.ready[0].recordings[0].file).not.toBe(plan.ready[1].recordings[0].file)
  })

  it('accoda una lezione divisa come un solo invio nell’ordine scelto, dopo la conferma', () => {
    const parts = [recording(2, 'parte-2.wav', first.key), recording(1, 'parte-1.wav', first.key)]
    const events = [first, second]
    const unconfirmed = planAssignments(parts, events, new Set(), [])
    expect(unconfirmed.ready).toEqual([])
    expect(unconfirmed.excluded[0].reason).toContain('conferma')
    const confirmed = planAssignments(parts, events, new Set([partsKey([...parts].reverse())]), [])
    expect(confirmed.excluded).toEqual([])
    expect(confirmed.ready).toHaveLength(1)
    expect(lessonFromAssignment(confirmed.ready[0], true)).toMatchObject({
      files: [parts[0].file, parts[1].file], calendar_entry_id: first.key, unisci: true, with_enrichment: true,
    })
  })

  it('segnala i nomi duplicati tra le parti di una singola lezione', () => {
    const parts = [recording(1, 'AUDIO.wav', first.key), recording(2, 'audio.wav', first.key)]
    const plan = planAssignments(parts, [first], new Set([partsKey(parts)]), [])
    expect(plan.ready).toEqual([])
    expect(plan.excluded[0].reason).toContain('stesso nome')
  })

  it('esclude le ore annullate, rimosse e quelle già riservate da un invio del lotto', () => {
    const cancelled = { ...second, status: 'annullata' }
    const plan = planAssignments([
      recording(1, 'prima.wav', first.key),
      recording(2, 'seconda.wav', second.key),
      recording(3, 'terza.wav', 'ovr_4'),
      recording(4, 'quarta.wav', ''),
    ], [first, cancelled], new Set(), [first])
    expect(plan.ready).toEqual([])
    expect(plan.excluded.map(({ reason }) => reason)).toEqual([
      'C’è già un invio per quest’ora.',
      'Ora annullata',
      'Ora rimossa dal calendario.',
      'Scegli un’ora per ogni registrazione.',
    ])
  })
})
