import type { Schemas } from '@/api/client'
import type { RecallQuestionDetail, RecallTypeInfo, RecallUnit, StudyUnit } from '@/api/recall'
import { questionTypeId, typeLabel } from '@/lib/recall'

export type StatusFilter = 'tutte' | 'pending' | 'asked'
export type OutcomeFilter = 'corretta' | 'sbagliata' | null

export type UnitSectionGroup = {
  id: string
  title: string
  units: { unit_id: string; title: string }[]
}

export type QuestionUnitGroup = {
  unitId: string
  title: string
  questions: RecallQuestionDetail[]
}

const CUSTOM_TYPE_COLORS = [
  'bg-fuchsia-700 dark:bg-fuchsia-400',
  'bg-emerald-500 dark:bg-emerald-300',
  'bg-orange-500 dark:bg-orange-300',
  'bg-sky-600 dark:bg-sky-400',
]

export function typeColorClass(typeId: string, customIndex = 0): string {
  if (typeId === 'quiz') return 'bg-indigo-700 dark:bg-indigo-400'
  if (typeId === 'mirata') return 'bg-teal-500 dark:bg-teal-300'
  if (typeId === 'vasta') return 'bg-amber-400 dark:bg-amber-300'
  if (typeId === '_deleted') return 'bg-muted-foreground/50'
  return CUSTOM_TYPE_COLORS[customIndex % CUSTOM_TYPE_COLORS.length]
}

export function resolveQuestionTypeKey(q: RecallQuestionDetail, registry: RecallTypeInfo[]): string {
  const id = questionTypeId(q)
  return registry.some((t) => t.id === id) ? id : '_deleted'
}

export function resolveQuestionEsito(q: RecallQuestionDetail): 'corretta' | 'sbagliata' | null {
  if (q.esito !== undefined) return q.esito ?? null
  if (q.outcome === 'sbagliata') return 'sbagliata'
  if (q.outcome === 'corretta' || q.outcome === 'parziale') return 'corretta'
  return null
}

export function formatScores(q: RecallQuestionDetail): string | null {
  if (q.type === 'quiz') return null
  const parts: string[] = []
  if (typeof q.grade === 'number') {
    parts.push(q.grade === 31 ? '30 e lode' : q.grade < 18 ? 'Insufficiente' : `${q.grade}/30`)
  }
  if (q.punteggi) {
    if (typeof q.punteggi.correttezza === 'number') parts.push(`Correttezza ${q.punteggi.correttezza}`)
    if (typeof q.punteggi.completezza === 'number') parts.push(`Completezza ${q.punteggi.completezza}`)
    if (typeof q.punteggi.attinenza === 'number') parts.push(`Attinenza ${q.punteggi.attinenza}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function formatUnits(units: string[]): string {
  if (units.length === 0) return ''
  if (units.length === 1) return units[0]
  if (units.length === 2) return `${units[0]} e ${units[1]}`
  return `${units.slice(0, -1).join(', ')} e ${units[units.length - 1]}`
}

export function formatRecallDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const thatDay = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const diffDays = Math.round((today.getTime() - thatDay.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays === 0) return 'oggi'
  if (diffDays === 1) return 'ieri'
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
}

export function questionMeta(q: RecallQuestionDetail, hideUnit: boolean, types: RecallTypeInfo[]): string {
  const parts: string[] = [typeLabel(questionTypeId(q), types)]
  if (!hideUnit && q.unit_ids.length > 0) {
    parts.push(`unità ${q.unit_ids.join(', ')}`)
  }
  // Le mostrate senza risposta ('asked') il ripasso le ripropone: restano da porre.
  if (q.status === 'pending' || q.status === 'asked') {
    parts.push('da porre')
  } else if (q.status === 'answered') {
    parts.push('posta')
  } else if (q.status === 'discarded') {
    parts.push('scartata')
  }
  return parts.join(' · ')
}

export function pluralTypeLabel(typeId: string, count: number, types: { id: string; label: string; plural: string }[]): string {
  if (typeId === '_deleted') return count === 1 ? 'tipo eliminato' : 'tipo eliminato'
  const entry = types.find((t) => t.id === typeId)
  if (!entry) return typeId
  if (count === 1) return entry.label.toLowerCase()
  return entry.plural.toLowerCase()
}

export function buildUnitSections({
  recallUnits,
  studyUnits,
  unitTitles,
  outlineMacros,
  questions,
}: {
  recallUnits?: RecallUnit[]
  studyUnits?: StudyUnit[]
  unitTitles?: Record<string, string>
  outlineMacros?: Schemas['OutlineMacro'][]
  questions?: RecallQuestionDetail[]
}): UnitSectionGroup[] {
  const titleByUnit = new Map<string, string>()
  const orderedIds: string[] = []
  const seen = new Set<string>()

  const pushUnit = (id: string, title?: string | null) => {
    if (!id) return
    if (title && !titleByUnit.has(id)) titleByUnit.set(id, title)
    if (!seen.has(id)) {
      seen.add(id)
      orderedIds.push(id)
    }
  }

  for (const u of recallUnits ?? []) pushUnit(u.unit_id, u.title)
  for (const u of studyUnits ?? []) pushUnit(u.id, u.title)
  for (const [id, title] of Object.entries(unitTitles ?? {})) pushUnit(id, title)
  for (const q of questions ?? []) {
    if (q.status !== 'discarded') {
      for (const uid of q.unit_ids) pushUnit(uid, unitTitles?.[uid])
    }
  }

  const macroTitles = new Map<string, string>()
  for (const m of outlineMacros ?? []) {
    macroTitles.set(String(m.id), m.title)
  }

  const groups = new Map<string, UnitSectionGroup>()
  for (const uid of orderedIds) {
    const macroId = uid.includes('.') ? uid.split('.')[0] : uid
    let group = groups.get(macroId)
    if (!group) {
      group = {
        id: macroId,
        title: macroTitles.get(macroId) || `Sezione ${macroId}`,
        units: [],
      }
      groups.set(macroId, group)
    }
    group.units.push({
      unit_id: uid,
      title: titleByUnit.get(uid) || `Unità ${uid}`,
    })
  }

  return Array.from(groups.values())
}

export function groupQuestionsByUnit(
  questions: RecallQuestionDetail[],
  sections: UnitSectionGroup[],
  unitTitles?: Record<string, string>,
): QuestionUnitGroup[] {
  const unitOrder = new Map<string, number>()
  const titleByUnit = new Map<string, string>()
  let idx = 0
  for (const section of sections) {
    for (const u of section.units) {
      unitOrder.set(u.unit_id, idx++)
      titleByUnit.set(u.unit_id, u.title)
    }
  }

  const byUnit = new Map<string, RecallQuestionDetail[]>()
  for (const q of questions) {
    const primaryUnit = q.unit_ids[0] || '_other'
    const bucket = byUnit.get(primaryUnit) ?? []
    bucket.push(q)
    byUnit.set(primaryUnit, bucket)
  }

  return Array.from(byUnit.entries())
    .sort(([a], [b]) => (unitOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (unitOrder.get(b) ?? Number.MAX_SAFE_INTEGER))
    .map(([unitId, list]) => ({
      unitId,
      title: titleByUnit.get(unitId) || unitTitles?.[unitId] || (unitId === '_other' ? 'Altre' : `Unità ${unitId}`),
      questions: list,
    }))
}
