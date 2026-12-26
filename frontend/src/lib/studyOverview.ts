import type { Schemas } from '@/api/client'
import { lessonTitle, type Lesson } from '@/lib/format'
import { studyTotal } from '@/lib/lessonsPage'

export type StudySummary = Schemas['StudySummary']
export type WrongQuestion = Schemas['StudyWrongQuestion']

/** Stato personalizzato come lo salva Impostazioni › Stati delle unità (colore = classe text-*;
 *  appresa = «Considera come appresa»). */
export type StatusStyle = { id: string; nome: string; colore: string; appresa?: boolean }

/** Unità che contano come apprese: Appresa più gli stati con «Considera come appresa». */
export function learnedOf(lesson: Lesson, statuses: readonly StatusStyle[] = []): number {
  return statuses.reduce((n, status) => n + (status.appresa ? lesson.study_custom?.[status.id] ?? 0 : 0), lesson.study_learned ?? 0)
}

/** Una lezione è finita quando ogni unità della scaletta è appresa (o conta come tale) o ignorata. */
export function lessonFinished(lesson: Lesson, statuses: readonly StatusStyle[] = []): boolean {
  return (lesson.unit_count ?? 0) > 0 && learnedOf(lesson, statuses) >= studyTotal(lesson)
}

/** Una fetta di anelli, barre e legenda: colore come classe text-* (si usa con bg/stroke-current). */
export type StudySegment = { key: string; label: string; count: number; color: string }

/** Unità per stato, senza doppi conteggi: gli stati personalizzati escono da «in apprendimento»
 *  (il server li conta lì) e prendono nome e colore; quelli eliminati restano in apprendimento.
 *  Ordine: apprese (e personalizzati che contano come appresi), in apprendimento, gli altri
 *  personalizzati nell'ordine delle Impostazioni, da imparare,
 *  ignorate. Da imparare ha color vuoto: è la traccia. */
export function studySegments(lessons: readonly Lesson[], statuses: readonly StatusStyle[] = []): StudySegment[] {
  let units = 0, learned = 0, learning = 0, ignored = 0
  for (const lesson of lessons) {
    units += lesson.unit_count ?? 0
    learned += lesson.study_learned ?? 0
    learning += lesson.study_learning ?? 0
    ignored += lesson.study_ignored ?? 0
  }
  const custom = statuses.map(status => ({
    key: status.id, label: status.nome, color: status.colore,
    count: lessons.reduce((n, lesson) => n + (lesson.study_custom?.[status.id] ?? 0), 0),
  }))
  const plainLearning = Math.max(0, learning - custom.reduce((n, entry) => n + entry.count, 0))
  return [
    { key: 'appreso', label: learned === 1 ? 'appresa' : 'apprese', count: learned, color: 'text-study-learned' },
    // Quelli che contano come appresi subito dopo Appresa: l'arco dell'appreso resta unito.
    ...custom.filter((_, i) => statuses[i].appresa),
    { key: 'in-apprendimento', label: 'in apprendimento', count: plainLearning, color: 'text-study-learning' },
    ...custom.filter((_, i) => !statuses[i].appresa),
    { key: 'da-imparare', label: 'da imparare', count: Math.max(0, units - learned - learning - ignored), color: '' },
    { key: 'ignorata', label: ignored === 1 ? 'ignorata' : 'ignorate', count: ignored, color: 'text-study-ignored' },
  ]
}

/** Etichetta per lettori di schermo e tooltip: «6 apprese · 12 Carte create · 0 da imparare». */
export function segmentsLabel(segments: readonly StudySegment[]): string {
  return segments.filter(seg => seg.count > 0 || seg.key === 'appreso' || seg.key === 'da-imparare')
    .map(seg => `${seg.count} ${seg.label}`).join(' · ')
}

/** Indicatori reali del gruppo o della selezione: solo conteggi, nessuna stima. */
export function studyTotals(lessons: readonly Lesson[], statuses: readonly StatusStyle[] = []) {
  let units = 0, learned = 0, learning = 0, ignored = 0, pending = 0, questions = 0, withUnits = 0
  let last: string | null = null
  for (const lesson of lessons) {
    if (lesson.unit_count != null) withUnits += 1
    units += lesson.unit_count ?? 0
    // Gli stati «Considera come appresa» passano da in apprendimento (dove li conta il server) ad apprese.
    const counted = learnedOf(lesson, statuses)
    learned += counted
    learning += (lesson.study_learning ?? 0) - (counted - (lesson.study_learned ?? 0))
    ignored += lesson.study_ignored ?? 0
    pending += lesson.recall_pending ?? 0
    questions += lesson.recall_questions ?? 0
    if (lesson.study_last_at && (!last || Date.parse(lesson.study_last_at) > Date.parse(last))) last = lesson.study_last_at
  }
  const toStudy = Math.max(0, units - ignored)
  const finished = lessons.filter(lesson => lessonFinished(lesson, statuses)).length
  return {
    segments: studySegments(lessons, statuses),
    lessons: lessons.length, withUnits, finished, units, toStudy, learned, learning, ignored,
    toLearn: Math.max(0, units - learned - learning - ignored),
    pending, questions, lastStudy: last,
    percent: toStudy ? Math.round(learned / toStudy * 100) : 0,
    shares: {
      learned: units ? learned / units * 100 : 0,
      learning: units ? learning / units * 100 : 0,
      ignored: units ? ignored / units * 100 : 0,
    },
  }
}

export type LessonProgressRow = {
  lesson: Lesson
  title: string
  total: number
  learned: number
  learning: number
  ignored: number
  percent: number
  finished: boolean
}

/** Righe per lezione, dalla più indietro (le finite in fondo, le senza scaletta in coda). */
export function lessonRows(lessons: readonly Lesson[], statuses: readonly StatusStyle[] = []): LessonProgressRow[] {
  return lessons.map(lesson => {
    const total = studyTotal(lesson)
    const learned = learnedOf(lesson, statuses)
    return {
      lesson, title: lessonTitle(lesson), total, learned,
      learning: (lesson.study_learning ?? 0) - (learned - (lesson.study_learned ?? 0)), ignored: lesson.study_ignored ?? 0,
      percent: total ? learned / total * 100 : 0, finished: lessonFinished(lesson, statuses),
    }
  }).sort((a, b) => Number(a.lesson.unit_count == null) - Number(b.lesson.unit_count == null)
    || Number(a.finished) - Number(b.finished) || a.percent - b.percent || a.lesson.data.localeCompare(b.lesson.data))
}

export type HeatCell = { date: string; value: number; units: number; answers: number; level: 0 | 1 | 2 | 3 | 4; future: boolean }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const parseDay = (value: string) => { const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d) }

/** Griglia annuale stile Anki: 53 colonne (settimane, da lunedì) per 7 righe. */
export function heatmapWeeks(summary: Pick<StudySummary, 'days' | 'today'>, weeks = 53): { weeks: HeatCell[][]; months: { index: number; label: string }[]; max: number } {
  const today = parseDay(summary.today)
  const byDay = new Map(summary.days.map(day => [day.date, day]))
  const monday = new Date(today)
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7) - 7 * (weeks - 1))
  const values = summary.days.map(day => day.units + day.answers).filter(v => v > 0).sort((a, b) => a - b)
  // Livelli sui quartili dei giorni attivi: un giorno eccezionale non spegne tutti gli altri.
  const q = (p: number) => values.length ? values[Math.floor(p * (values.length - 1))] : 0
  const steps = [q(0.25), q(0.5), q(0.75)]
  const level = (v: number): HeatCell['level'] => v <= 0 ? 0 : v <= steps[0] ? 1 : v <= steps[1] ? 2 : v <= steps[2] ? 3 : 4
  const result: HeatCell[][] = []
  const months: { index: number; label: string }[] = []
  let lastMonth = -1
  for (let w = 0; w < weeks; w += 1) {
    const column: HeatCell[] = []
    for (let d = 0; d < 7; d += 1) {
      const day = new Date(monday)
      day.setDate(monday.getDate() + w * 7 + d)
      const key = iso(day)
      const entry = byDay.get(key)
      const units = entry?.units ?? 0, answers = entry?.answers ?? 0
      column.push({ date: key, units, answers, value: units + answers, level: level(units + answers), future: day > today })
      if (d === 0 && day.getMonth() !== lastMonth) {
        if (w > 0 || day.getDate() <= 7) months.push({ index: w, label: day.toLocaleDateString('it-IT', { month: 'short' }) })
        lastMonth = day.getMonth()
      }
    }
    result.push(column)
  }
  return { weeks: result, months, max: values.at(-1) ?? 0 }
}

export type WrongGroup = { key: string; unitTitle: string; lessonTitle: string; lessonId: number; keys: string[] }

/** Domande sbagliate raggruppate per unità, dalle unità con più errori. */
export function wrongByUnit(wrong: readonly WrongQuestion[]): WrongGroup[] {
  const groups = new Map<string, WrongGroup>()
  for (const item of wrong) {
    const key = `${item.lesson_id}:${item.unit_id}`
    const group = groups.get(key) ?? { key, unitTitle: item.unit_title || 'Unità', lessonTitle: item.lesson_title, lessonId: item.lesson_id, keys: [] }
    group.keys.push(`${item.lesson_id}:${item.question_id}`)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => b.keys.length - a.keys.length || a.unitTitle.localeCompare(b.unitTitle, 'it'))
}

/** Dove va il ripasso mirato: la lezione con ?domande=id, o la selezione con le chiavi lezione:domanda. */
export function wrongRecallPath(keys: readonly string[], selectionPath: (ids: number[]) => string): string {
  const lessonIds = [...new Set(keys.map(key => Number(key.split(':')[0])))]
  if (lessonIds.length === 1) {
    const ids = keys.map(key => key.slice(key.indexOf(':') + 1))
    return `/lezioni/${lessonIds[0]}/recall?domande=${encodeURIComponent(ids.join(','))}`
  }
  return `${selectionPath(lessonIds)}?domande=${encodeURIComponent(keys.join(','))}`
}

export function dayLabel(value: string): string {
  return parseDay(value).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}

export function etaLabel(value: string, now = new Date()): string {
  const d = parseDay(value)
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}
