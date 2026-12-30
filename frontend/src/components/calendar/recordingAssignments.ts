import type { CalendarEventView } from '@/api/calendar'
import type { NewLesson } from '@/api/jobs'
import { AUDIO_EXTENSIONS } from '@/lib/jobs'

export type Recording = { id: number; file: File; eventKey: string }
type Assignment = { event?: CalendarEventView; recordings: Recording[] }
export type ReadyAssignment = Assignment & { event: CalendarEventView }

export function eventUnavailable(event: CalendarEventView) {
  if (event.status === 'annullata') return 'Ora annullata'
  if (event.is_recorded) return 'Ora già registrata'
  return null
}

export function recordingProblem(file: File) {
  const name = file.name.trim()
  if (name.startsWith('.') || !AUDIO_EXTENSIONS.includes(name.slice(name.lastIndexOf('.')).toLowerCase())) {
    return 'Formato audio non ammesso.'
  }
  return file.size === 0 ? 'File vuoto. Scegli un’altra registrazione.' : null
}

export function partsKey(recordings: Recording[]) {
  return recordings.map(({ id }) => id).sort((a, b) => a - b).join(',')
}

export function groupRecordings(recordings: Recording[]) {
  const groups = new Map<string, Recording[]>()
  for (const recording of recordings) {
    const group = groups.get(recording.eventKey)
    if (group) group.push(recording)
    else groups.set(recording.eventKey, [recording])
  }
  return groups
}

export function planAssignments(
  recordings: Recording[],
  events: CalendarEventView[],
  confirmedParts: ReadonlySet<string>,
  reserved: CalendarEventView[],
) {
  const byKey = new Map(events.map(event => [event.key, event]))
  const ready: ReadyAssignment[] = []
  const excluded: Array<Assignment & { reason: string }> = []
  const identity = (event: CalendarEventView) => `${event.date}|${event.start_time}|${event.materia.trim().toUpperCase()}`
  const reservedIdentities = new Set(reserved.map(identity))
  const reservedKeys = new Set(reserved.map(event => event.key))
  const assignedIdentities = new Set<string>()
  for (const [key, files] of groupRecordings(recordings)) {
    const event = byKey.get(key)
    const assignment = { event, recordings: files }
    if (!event) {
      excluded.push({ ...assignment, reason: key ? 'Ora rimossa dal calendario.' : 'Scegli un’ora per ogni registrazione.' })
      continue
    }
    const lesson = identity(event)
    const names = new Set(files.map(({ file }) => file.name.trim().toLowerCase()))
    const reason = eventUnavailable(event)
      ?? (reservedKeys.has(key) || reservedIdentities.has(lesson) ? 'C’è già un invio per quest’ora.' : null)
      ?? (assignedIdentities.has(lesson) ? 'Materia e ora coincidono con un’altra lezione del riepilogo.' : null)
      ?? files.map(({ file }) => recordingProblem(file)).find(Boolean)
      ?? (files.length > 1 && !confirmedParts.has(partsKey(files)) ? 'Più registrazioni per la stessa ora. Cambia l’ora o conferma che sono parti della stessa lezione.' : null)
      ?? (names.size < files.length ? 'Due parti hanno lo stesso nome. Rinomina un file e aggiungilo di nuovo.' : null)
    if (reason) excluded.push({ ...assignment, reason })
    else {
      ready.push({ event, recordings: files })
      assignedIdentities.add(lesson)
    }
  }
  return { ready, excluded }
}

export function lessonFromAssignment({ event, recordings }: ReadyAssignment, enrichment: boolean): NewLesson {
  return {
    files: recordings.map(({ file }) => file),
    calendar_entry_id: event.key,
    calendar_date: event.date,
    date: event.date,
    materia: event.materia,
    docente: event.docente?.trim() ?? '',
    ora: event.start_time,
    unisci: recordings.length > 1 ? true : undefined,
    run: true,
    mock: false,
    auto_accept: false,
    with_review: false,
    with_enrichment: enrichment,
  }
}
