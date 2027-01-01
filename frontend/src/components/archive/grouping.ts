import type { ArchiveRow } from '@/api/archive'

/** Ordine dei file dentro ogni gruppo: i più recenti, per nome o i più pesanti. */
export type ArchiveSort = 'data' | 'nome' | 'peso'

export type GroupMode = 'lezione' | 'tipo' | 'nessuno'

export type ArchiveFileItem = {
  kind: 'file'
  file: ArchiveRow
  otherLessonsCount: number
  usedPages: number[] | null
  isNew: boolean
}

export type ArchivePhotoClusterItem = {
  kind: 'photos'
  id: string
  files: ArchiveRow[]
  date: string
  lessonId: number | null
  lessonTitle: string | null
  isNew: boolean
}

export type ArchiveGroupItem = ArchiveFileItem | ArchivePhotoClusterItem

export type ArchiveGroup = {
  id: string
  kind: 'lesson' | 'unassigned' | 'type' | 'flat'
  title: string
  date: string | null
  lessonId: number | null
  fileCount: number
  items: ArchiveGroupItem[]
}

const SHORT_MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic']
const LONG_MONTHS = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
]

const WHATSAPP_RE = /^WhatsApp Image (\d{4})-(\d{2})-(\d{2}) at (\d{2})\.(\d{2})(?:\.\d{2})?(?:\s*\(\d+\))?\.[^.]+$/i
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const SEVEN_DAYS_MS = 7 * 86_400_000

const TYPE_GROUPS: readonly [string, string][] = [
  ['slide', 'PDF e slide'],
  ['immagine', 'Foto'],
  ['audio', 'Audio'],
  ['testo', 'Testo'],
]

export const color = (id: number | null) =>
  id === null ? '#cbd5e1' : ['#5d8dc5', '#b47d9e', '#70a695', '#b79b58', '#9386bb'][id % 5]

const MIN_RATIO = 9 / 16
const MAX_RATIO = 21 / 9

export function clampAspectRatio(width: number, height: number): number {
  if (!width || !height) return 4 / 3
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, width / height))
}

/** Minuti di un audio; null se la durata non è nota (mai «0 min»). */
export function audioMinutes(seconds: number | null | undefined): string | null {
  return seconds ? `${Math.max(1, Math.round(seconds / 60))} min` : null
}

export function plural(n: number, singular: string, pluralForm: string): string {
  return `${n} ${n === 1 ? singular : pluralForm}`
}

type DateParts = { year: number; monthIndex: number; day: number; date: Date }

function parseDateParts(value: string): DateParts | null {
  if (!value) return null
  const dateOnly = DATE_ONLY_RE.exec(value.trim())
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const monthIndex = Number(dateOnly[2]) - 1
    const day = Number(dateOnly[3])
    if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null
    return { year, monthIndex, day, date: new Date(year, monthIndex, day) }
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return {
    year: date.getFullYear(),
    monthIndex: date.getMonth(),
    day: date.getDate(),
    date,
  }
}

export function formatShortDate(value: string, now = new Date()): string {
  const parts = parseDateParts(value)
  if (!parts) return ''
  const base = `${parts.day} ${SHORT_MONTHS[parts.monthIndex]}`
  return parts.year === now.getFullYear() ? base : `${base} ${parts.year}`
}

export function formatLongDayMonth(value: string, now = new Date()): string {
  const parts = parseDateParts(value)
  if (!parts) return ''
  const base = `${parts.day} ${LONG_MONTHS[parts.monthIndex]}`
  return parts.year === now.getFullYear() ? base : `${base} ${parts.year}`
}

export function isRecent(aggiuntoIl: string, now = new Date()): boolean {
  const parts = parseDateParts(aggiuntoIl)
  if (!parts) return false
  const diff = now.getTime() - parts.date.getTime()
  return diff <= SEVEN_DAYS_MS && diff >= -86_400_000
}

function dayKey(value: string): string {
  const parts = parseDateParts(value)
  if (!parts) return value.slice(0, 10)
  return `${parts.year}-${String(parts.monthIndex + 1).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

export function displayName(nome: string): string {
  const match = WHATSAPP_RE.exec(nome.trim())
  if (!match) return nome
  const monthIndex = Number(match[2]) - 1
  const day = Number(match[3])
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return nome
  return `Foto WhatsApp · ${day} ${SHORT_MONTHS[monthIndex]}, ${match[4]}:${match[5]}`
}

export function fileTypeLabel(
  row: Pick<ArchiveRow, 'nome' | 'tipo'>,
  isLandscape?: boolean | null,
): string {
  const dot = row.nome.lastIndexOf('.')
  const ext = dot >= 0 ? row.nome.slice(dot).toLowerCase() : ''
  if (ext === '.pptx') return 'Presentazione'
  if (ext === '.pdf') return isLandscape ? 'PDF di slide' : 'PDF'
  if (row.tipo === 'immagine') return 'Foto'
  if (row.tipo === 'audio') return 'Audio'
  if (row.tipo === 'testo') return 'Testo'
  if (row.tipo === 'slide') return 'PDF di slide'
  return ext ? ext.slice(1).toUpperCase() : 'File'
}

function sortFiles(files: ArchiveRow[], sort: ArchiveSort): ArchiveRow[] {
  if (sort === 'nome') return [...files].sort((a, b) => a.nome.localeCompare(b.nome, 'it', { numeric: true, sensitivity: 'base' }))
  if (sort === 'peso') return [...files].sort((a, b) => b.dimensione - a.dimensione)
  return [...files].sort((a, b) => (b.aggiunto_il || '').localeCompare(a.aggiunto_il || ''))
}

function collapsePhotos(
  items: ArchiveFileItem[],
  groupKey: string,
  lessonId: number | null,
  lessonTitle: string | null,
  splitByDay: boolean,
): ArchiveGroupItem[] {
  const buckets = new Map<string, ArchiveFileItem[]>()
  for (const item of items) {
    if (item.file.tipo !== 'immagine') continue
    const key = splitByDay ? dayKey(item.file.aggiunto_il) : '__all__'
    buckets.set(key, [...(buckets.get(key) ?? []), item])
  }

  const emitted = new Set<string>()
  const result: ArchiveGroupItem[] = []
  for (const item of items) {
    if (item.file.tipo !== 'immagine') {
      result.push(item)
      continue
    }
    const key = splitByDay ? dayKey(item.file.aggiunto_il) : '__all__'
    const bucket = buckets.get(key) ?? [item]
    if (bucket.length < 2) {
      result.push(item)
      continue
    }
    if (emitted.has(key)) continue
    emitted.add(key)
    result.push({
      kind: 'photos',
      id: splitByDay ? `photos:${groupKey}:${key}` : `photos:${groupKey}`,
      files: bucket.map((b) => b.file),
      date: bucket[0].file.aggiunto_il,
      lessonId,
      lessonTitle,
      isNew: bucket.some((b) => b.isNew),
    })
  }
  return result
}

export function groupFiles(files: ArchiveRow[], mode: GroupMode, now = new Date(), sort: ArchiveSort = 'data'): ArchiveGroup[] {
  const sorted = sortFiles(files, sort)
  if (sorted.length === 0) return []

  if (mode === 'nessuno') {
    return [
      {
        id: 'flat',
        kind: 'flat',
        title: '',
        date: null,
        lessonId: null,
        fileCount: sorted.length,
        items: sorted.map((file) => ({
          kind: 'file',
          file,
          otherLessonsCount: Math.max(0, file.lezioni.length - 1),
          usedPages: file.lezioni[0]?.pagine ?? null,
          isNew: false,
        })),
      },
    ]
  }

  if (mode === 'tipo') {
    const byType = new Map<string, ArchiveRow[]>()
    for (const file of sorted) {
      byType.set(file.tipo, [...(byType.get(file.tipo) ?? []), file])
    }
    const knownKeys = new Set(TYPE_GROUPS.map(([k]) => k))
    const order: [string, string][] = [
      ...TYPE_GROUPS,
      ...[...byType.keys()].filter((k) => !knownKeys.has(k)).map((k): [string, string] => [k, k]),
    ]
    const groups: ArchiveGroup[] = []
    for (const [tipo, label] of order) {
      const list = byType.get(tipo)
      if (!list || list.length === 0) continue
      const fileItems: ArchiveFileItem[] = list.map((file) => ({
        kind: 'file',
        file,
        otherLessonsCount: Math.max(0, file.lezioni.length - 1),
        usedPages: file.lezioni[file.lezioni.length - 1]?.pagine ?? null,
        isNew: file.lezioni.length === 0 && isRecent(file.aggiunto_il, now),
      }))
      groups.push({
        id: `type:${tipo}`,
        kind: 'type',
        title: label,
        date: null,
        lessonId: null,
        fileCount: list.length,
        items: tipo === 'immagine' ? collapsePhotos(fileItems, `type:${tipo}`, null, null, false) : fileItems,
      })
    }
    return groups
  }

  // Modalità 'lezione'
  const lessonMap = new Map<
    string,
    { id: number | null; titolo: string; data: string; entries: { file: ArchiveRow; usedPages: number[] | null }[] }
  >()
  const unassigned: ArchiveRow[] = []

  for (const file of sorted) {
    if (!file.lezioni || file.lezioni.length === 0) {
      unassigned.push(file)
      continue
    }
    const lessonsSorted = [...file.lezioni].sort(
      (a, b) => (b.data || '').localeCompare(a.data || '') || (b.id ?? 0) - (a.id ?? 0),
    )
    const primary = lessonsSorted[0]
    const key = primary.id != null ? `lesson:${primary.id}` : `lesson-name:${primary.data}:${primary.titolo}`
    const existing = lessonMap.get(key)
    if (existing) {
      existing.entries.push({ file, usedPages: primary.pagine })
    } else {
      lessonMap.set(key, {
        id: primary.id,
        titolo: primary.titolo,
        data: primary.data,
        entries: [{ file, usedPages: primary.pagine }],
      })
    }
  }

  const lessonGroups: ArchiveGroup[] = [...lessonMap.entries()]
    .sort(([, a], [, b]) => (b.data || '').localeCompare(a.data || '') || (b.id ?? 0) - (a.id ?? 0))
    .map(([key, group]) => {
      const fileItems: ArchiveFileItem[] = group.entries.map(({ file, usedPages }) => ({
        kind: 'file',
        file,
        otherLessonsCount: Math.max(0, file.lezioni.length - 1),
        usedPages,
        isNew: false,
      }))
      return {
        id: key,
        kind: 'lesson',
        title: group.titolo,
        date: group.data,
        lessonId: group.id,
        fileCount: group.entries.length,
        items: collapsePhotos(fileItems, key, group.id, group.titolo, false),
      }
    })

  if (unassigned.length > 0) {
    const fileItems: ArchiveFileItem[] = unassigned.map((file) => ({
      kind: 'file',
      file,
      otherLessonsCount: 0,
      usedPages: null,
      isNew: isRecent(file.aggiunto_il, now),
    }))
    lessonGroups.push({
      id: 'unassigned',
      kind: 'unassigned',
      title: 'Non ancora in una lezione',
      date: null,
      lessonId: null,
      fileCount: unassigned.length,
      items: collapsePhotos(fileItems, 'unassigned', null, null, true),
    })
  }

  return lessonGroups
}
