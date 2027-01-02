import type { CalendarEventView } from '@/api/calendar'

export const STATUS_LABELS: Record<string, string> = {
  seguire: 'Da seguire',
  seguita: 'Seguita',
  nonseguita: 'Non seguita',
  saltare: 'Da saltare',
  annullata: 'Annullata',
}

/** Un'ora con la lezione è «Seguita»; con la pianificazione, finché non è passata, è «In programma». */
export const lessonStatusLabel = (event: CalendarEventView) => event.status === 'seguire' ? 'In programma' : 'Seguita'

export function getEventTooltip(e: CalendarEventView): string {
  const time = `${e.start_time}–${e.end_time}`
  let desc = ''
  if (e.lesson) {
    if (e.lesson.units_total > 0) {
      desc = `${lessonStatusLabel(e)} · ${e.lesson.units_learned}/${e.lesson.units_total} unità apprese`
    } else {
      desc = `${lessonStatusLabel(e)} · in rielaborazione`
    }
  } else {
    desc = STATUS_LABELS[e.status] ?? 'Da seguire'
  }
  let out = `${e.materia} · ${time}${e.docente ? ` · ${e.docente}` : ''}\n${desc}`
  if (e.is_modified) {
    out += '\nSolo questa settimana'
  }
  if (e.note) {
    out += `\nNota: ${e.note}`
  }
  return out
}

export function formatEventDate(iso: string): string {
  try {
    const d = new Date(`${iso}T00:00:00Z`)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleDateString('it-IT', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).replace(/\./g, '')
  } catch {
    return iso
  }
}
