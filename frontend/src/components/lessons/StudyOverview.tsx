import { BookOpen, Brain, Check } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { errorMessage } from '@/api/client'
import { useSettings } from '@/api/settings'
import { useRestoreWrong, useStudySummary } from '@/api/studySummary'
import type { CustomStudyStatus } from '@/components/study/studyProgress'
import { studyDate } from '@/components/study/studyProgress'
import { Alert } from '@/components/ui/alert'
import { IconButton, IconLink } from '@/components/ui/icon-button'
import type { Lesson } from '@/lib/format'
import { selectionRecallPath } from '@/lib/recallView'
import {
  dayLabel, etaLabel, heatmapWeeks, lessonRows, studyTotals, wrongByUnit, wrongRecallPath,
  type HeatCell, type StudySummary,
} from '@/lib/studyOverview'
import { cn } from '@/lib/utils'

type Totals = ReturnType<typeof studyTotals>

const num = (value: number | null | undefined) => (value ?? 0).toLocaleString('it-IT', { maximumFractionDigits: 1 })

/** Anello del gruppo: apprese, in apprendimento, ignorate in fondo; al centro la percentuale appresa. */
export function StudyDonut({ totals, size = 84, className }: { totals: Totals; size?: number; className?: string }) {
  const { learned, learning, ignored } = totals.shares
  return (
    <svg width={size} height={size} viewBox="0 0 42 42" role="img" aria-label={`${totals.percent}% delle unità da studiare è appreso`} className={cn('shrink-0 -rotate-90', className)}>
      <circle cx="21" cy="21" r="17" fill="none" strokeWidth="5" pathLength="100" className="stroke-study-track" />
      <circle cx="21" cy="21" r="17" fill="none" strokeWidth="5" pathLength="100" className="stroke-study-learned" strokeDasharray={`${learned} ${100 - learned}`} />
      <circle cx="21" cy="21" r="17" fill="none" strokeWidth="5" pathLength="100" className="stroke-study-learning" strokeDasharray={`${learning} ${100 - learning}`} strokeDashoffset={-learned} />
      <circle cx="21" cy="21" r="17" fill="none" strokeWidth="5" pathLength="100" className="stroke-study-ignored" strokeDasharray={`${ignored} ${100 - ignored}`} strokeDashoffset={-(100 - ignored)} />
      <text x="21" y="21" transform="rotate(90 21 21)" textAnchor="middle" dominantBaseline="central" className="fill-foreground text-[9px] font-semibold">{totals.percent}%</text>
    </svg>
  )
}

export function UnitsBar({ totals, className }: { totals: Totals; className?: string }) {
  return (
    <div className={cn('flex h-2 overflow-hidden rounded-full bg-study-track', className)} role="img"
      aria-label={`${totals.learned} unità apprese, ${totals.learning} in apprendimento, ${totals.toLearn} da imparare, ${totals.ignored} ignorate`}>
      <span className="bg-study-learned" style={{ width: `${totals.shares.learned}%` }} />
      <span className="bg-study-learning" style={{ width: `${totals.shares.learning}%` }} />
      <span className="flex-1" />
      <span className="bg-study-ignored" style={{ width: `${totals.shares.ignored}%` }} />
    </div>
  )
}

export function Stat({ label, value, of, suffix, note, tone, compact = false }: { label: string; value: string | number; of?: string | number; suffix?: string; note?: string; tone?: 'success'; compact?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-lg bg-muted/60', compact ? 'px-2.5 py-2' : 'p-3', tone === 'success' && 'bg-success-soft text-success')}>
      <div className={cn('text-muted-foreground', compact ? 'truncate text-[12px]' : 'text-meta', tone === 'success' && 'text-success')}>{label}</div>
      <div className="mt-0.5 text-[20px] font-semibold leading-tight tabular-nums">
        {value}{of != null && <span className="text-meta font-normal text-muted-foreground"> / {of}</span>}{suffix && <span className="text-meta font-normal text-muted-foreground"> {suffix}</span>}
      </div>
      {note && <div className={cn('mt-0.5 text-meta text-muted-foreground [overflow-wrap:anywhere]', tone === 'success' && 'text-success')}>{note}</div>}
    </div>
  )
}

/** Ripasso del gruppo (cervello) e prossima unità da studiare (libro), come nel resto di RT. */
export function StudyActions({ lessons, summary }: { lessons: readonly Lesson[]; summary?: StudySummary }) {
  const ready = lessons.filter(lesson => lesson.phases.rewrite === 'VALID')
  const next = summary?.next_unit
  return (
    <>
      <IconLink label={lessons.length === 1 ? 'Ripasso della lezione' : `Ripasso delle ${ready.length} lezioni`} icon={Brain}
        to={ready.length ? selectionRecallPath(ready.map(lesson => lesson.id)) : '/'}
        unavailable={ready.length === 0 ? 'nessuna lezione ha la rielaborazione' : null} />
      <IconLink label={next ? `Studia: ${next.unit_title}` : 'Studia la prossima unità'} icon={BookOpen}
        to={next ? `/studio/lezione/${next.lesson_id}?unita=${encodeURIComponent(next.unit_id)}` : '/'}
        unavailable={!summary ? 'caricamento' : next ? null : 'nessuna unità da studiare'} />
    </>
  )
}

function ForecastCard({ summary, totals }: { summary: StudySummary; totals: Totals }) {
  const f = summary.forecast
  const points = summary.weekly
  const goal = Math.max(1, totals.toStudy)
  const todayIndex = points.length - 1
  // L'asse x arriva alla fine prevista (se c'è) per disegnare la proiezione tratteggiata.
  const etaWeeks = f.status === 'ok' && f.eta ? Math.max(1, Math.ceil((Date.parse(f.eta) - Date.parse(summary.today)) / 6048e5)) : 0
  const span = todayIndex + etaWeeks
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  useEffect(() => {
    const element = box.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const W = width, H = 150, L = 34, R = 10, T = 12, B = 22
  const x = (i: number) => L + (span ? i / span : 0) * (W - L - R)
  const y = (v: number) => T + (1 - Math.min(v, goal) / goal) * (H - T - B)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.learned).toFixed(1)}`).join(' ')
  const last = points.at(-1)?.learned ?? 0
  const message = f.status === 'done' ? 'Tutte le unità sono apprese.'
    : f.status === 'few_data' ? 'Ancora pochi dati per una stima: servono almeno 5 unità apprese in 3 giorni diversi nelle ultime 8 settimane.'
      : f.status === 'far' ? `Al ritmo attuale (${num(f.per_week)} unità a settimana) ci vorrebbero più di due anni.`
        : null
  return (
    <section className="rounded-lg border p-4" data-testid="study-forecast">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="flex-1 text-body font-semibold">Ritmo</h3>
        {f.status === 'ok' && <span className="text-meta text-muted-foreground">{num(f.per_week)} unità a settimana · {num(f.active_days_per_week)} giorni di studio a settimana</span>}
      </div>
      {f.status === 'ok' && f.eta && (
        <p className="mt-1 text-meta">
          Fine prevista <strong className="font-semibold text-success">verso il {etaLabel(f.eta)}</strong>
          {f.eta_min && f.eta_max && f.eta_min !== f.eta_max && <span className="text-muted-foreground"> (fra il {etaLabel(f.eta_min)} e il {etaLabel(f.eta_max)})</span>}
        </p>
      )}
      {message && <p className="mt-1 text-meta text-muted-foreground">{message}</p>}
      <div ref={box} className="mt-2 w-full"><svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={`Unità apprese nelle ultime ${points.length} settimane: ${last} su ${goal}`}>
        <line x1={L} x2={W - R} y1={y(goal)} y2={y(goal)} className="stroke-border" strokeDasharray="3 4" />
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="stroke-border" />
        <text x={L - 6} y={y(goal)} textAnchor="end" dominantBaseline="central" className="fill-muted-foreground text-[11px]">{goal}</text>
        <text x={L - 6} y={y(0)} textAnchor="end" dominantBaseline="central" className="fill-muted-foreground text-[11px]">0</text>
        <path d={`${line} L${x(todayIndex).toFixed(1)} ${y(0)} L${x(0)} ${y(0)} Z`} className="fill-study-learned/15" />
        <path d={line} fill="none" strokeWidth="2.5" className="stroke-study-learned" strokeLinejoin="round" />
        {etaWeeks > 0 && <path d={`M${x(todayIndex)} ${y(last)} L${x(span)} ${y(goal)}`} fill="none" strokeWidth="2" strokeDasharray="5 5" className="stroke-study-learned" />}
        <circle cx={x(todayIndex)} cy={y(last)} r="4" className="fill-study-learned" />
        <text x={x(0)} y={H - 6} className="fill-muted-foreground text-[11px]">{etaLabel(points[0].date)}</text>
        <text x={x(todayIndex)} y={H - 6} textAnchor={etaWeeks ? 'middle' : 'end'} className="fill-muted-foreground text-[11px]">oggi</text>
        {etaWeeks > 0 && f.eta && <text x={x(span)} y={H - 6} textAnchor="end" className="fill-success text-[11px]">{etaLabel(f.eta)}</text>}
      </svg></div>
    </section>
  )
}

function LessonsProgress({ lessons }: { lessons: readonly Lesson[] }) {
  const rows = useMemo(() => lessonRows(lessons), [lessons])
  return (
    <section className="rounded-lg border p-4" data-testid="study-lessons">
      <h3 className="mb-1 text-body font-semibold">Lezione per lezione</h3>
      <ul className="flex flex-col">
        {rows.map(row => (
          <li key={row.lesson.id} className="border-t first:border-t-0">
            <Link to={`/studio/lezione/${row.lesson.id}`} className="grid grid-cols-[minmax(0,1fr)_minmax(80px,160px)_64px] items-center gap-3 rounded px-1 py-2 hover:bg-muted max-sm:grid-cols-[minmax(0,1fr)_64px]">
              <span className="min-w-0">
                <span className="block truncate text-body">{row.title}</span>
              </span>
              <span className="flex h-1.5 overflow-hidden rounded-full bg-study-track max-sm:hidden" aria-hidden>
                <span className="bg-study-learned" style={{ width: `${row.total ? row.learned / row.total * 100 : 0}%` }} />
                <span className="bg-study-learning" style={{ width: `${row.total ? Math.min(row.learning, row.total - row.learned) / row.total * 100 : 0}%` }} />
              </span>
              <span className={cn('text-right text-meta tabular-nums', row.finished && 'font-medium text-success')}>
                {row.lesson.unit_count == null ? '—' : row.finished ? <><Check className="inline size-3.5" aria-hidden /> finita</> : `${row.learned}/${row.total}`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

const wrongLabel = (n: number) => (n === 1 ? 'Ripassa la domanda sbagliata' : `Ripassa le ${n} sbagliate`)

function RecallCard({ summary, lessons }: { summary: StudySummary; lessons: readonly Lesson[] }) {
  const navigate = useNavigate()
  const restore = useRestoreWrong()
  const groups = useMemo(() => wrongByUnit(summary.wrong), [summary.wrong])
  const { answered_questions: answered, correct, wrong } = summary.recall
  const pending = lessons.reduce((n, lesson) => n + (lesson.recall_pending ?? 0), 0)
  const review = (keys: string[]) => restore.mutate({ lessonIds: lessons.map(lesson => lesson.id), keys }, {
    onSuccess: ({ keys: restored }) => { if (restored.length) void navigate(wrongRecallPath(restored, selectionRecallPath)) },
  })
  const correctShare = answered ? correct / answered * 100 : 0
  return (
    <section className="flex min-w-0 flex-col rounded-lg border p-4" data-testid="study-recall">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-body font-semibold">Ripassi</h3>
        {summary.wrong.length > 0 && <IconButton label={wrongLabel(summary.wrong.length)} icon={Brain} unavailable={restore.isPending ? 'preparazione in corso' : null}
          onClick={() => review(summary.wrong.map(item => `${item.lesson_id}:${item.question_id}`))} data-testid="review-all-wrong" />}
        {/* Sbagliate contate ma non ripassabili (unità in attesa della Verifica): il pulsante c'è, spento, e dice perché. */}
        {summary.wrong.length === 0 && wrong > 0 && <IconButton label={wrongLabel(wrong)} icon={Brain} unavailable="in attesa della Verifica" data-testid="review-all-wrong" />}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
        <span><span className="text-[20px] font-semibold tabular-nums">{answered ? `${Math.round(correctShare)}%` : '—'}</span> <span className="text-meta text-muted-foreground">corrette</span></span>
        <span><span className="text-[20px] font-semibold tabular-nums">{pending}</span> <span className="text-meta text-muted-foreground">da fare</span></span>
      </div>
      {answered > 0 && <>
        <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-study-track" role="img" aria-label={`${correct} corrette e ${wrong} sbagliate su ${answered} domande con risposta`}>
          <span className="bg-study-learned" style={{ width: `${correctShare}%` }} />
          <span className="bg-study-ignored" style={{ width: `${100 - correctShare}%` }} />
        </div>
        <div className="mt-1 text-meta text-muted-foreground">{correct} {correct === 1 ? 'corretta' : 'corrette'} · {wrong} {wrong === 1 ? 'sbagliata' : 'sbagliate'} su {answered} {answered === 1 ? 'domanda' : 'domande'}</div>
      </>}
      {restore.isError && <Alert tone="danger" className="mt-2">{errorMessage(restore.error)}</Alert>}
      {groups.length > 0 && <>
        <h4 className="mt-3 text-meta font-semibold">Da riprendere</h4>
        <ul className="mt-1 flex flex-col">
          {groups.slice(0, 5).map(group => (
            <li key={group.key} className="flex items-center gap-2 border-t py-1 first:border-t-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-meta">{group.unitTitle}</span>
                {lessons.length > 1 && <span className="block truncate text-[12px] text-muted-foreground">{group.lessonTitle}</span>}
              </span>
              <span className="text-meta tabular-nums text-danger">{group.keys.length}</span>
              <IconButton label={`${wrongLabel(group.keys.length)} di questa unità`} icon={Brain}
                className="size-8 min-h-8 min-w-8 [&_svg]:size-4" unavailable={restore.isPending ? 'preparazione in corso' : null}
                onClick={() => review(group.keys)} />
            </li>
          ))}
        </ul>
      </>}
      {answered === 0 && <p className="mt-2 text-meta text-muted-foreground">Nessuna risposta ai ripassi finora.</p>}
    </section>
  )
}

const LEVELS = ['bg-muted', 'bg-study-learned/25', 'bg-study-learned/50', 'bg-study-learned/75', 'bg-study-learned']

function cellText(cell: HeatCell) {
  if (!cell.value) return `${dayLabel(cell.date)}: niente`
  const parts = [cell.units && `${cell.units} ${cell.units === 1 ? 'unità appresa' : 'unità apprese'}`, cell.answers && `${cell.answers} ${cell.answers === 1 ? 'risposta' : 'risposte'}`]
  return `${dayLabel(cell.date)}: ${parts.filter(Boolean).join(' · ')}`
}

/** Attività dell'ultimo anno, stile Anki: un quadratino per giorno, le colonne sono le settimane. */
export function StudyHeatmap({ summary }: { summary: StudySummary }) {
  const { weeks, months } = useMemo(() => heatmapWeeks(summary), [summary])
  const [hover, setHover] = useState<HeatCell | null>(null)
  return (
    <section className="rounded-lg border p-4" data-testid="study-heatmap">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="flex-1 text-body font-semibold">Attività dell'ultimo anno</h3>
        <span className="text-meta text-muted-foreground">{summary.active_days} {summary.active_days === 1 ? 'giorno' : 'giorni'} di studio · serie attuale {summary.streak}</span>
      </div>
      <div className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-1.5">
        <span />
        <div className="relative mb-1 h-4 text-[11px] text-muted-foreground">
          {months.map(month => <span key={`${month.index}`} className="absolute" style={{ left: `${month.index / weeks.length * 100}%` }}>{month.label}</span>)}
        </div>
        <div className="grid grid-rows-7 gap-[2px] text-[10px] leading-none text-muted-foreground" aria-hidden>
          {['lun', '', 'mer', '', 'ven', '', 'dom'].map((label, i) => <span key={i} className="flex items-center">{label}</span>)}
        </div>
        <div className="grid gap-[2px]" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}
          role="img" aria-label={`${summary.active_days} giorni di studio nell'ultimo anno`} onMouseLeave={() => setHover(null)}>
          {weeks.map((column, w) => (
            <div key={w} className="grid grid-rows-7 gap-[2px]">
              {column.map(cell => (
                <span key={cell.date} data-level={cell.level}
                  className={cn('aspect-square rounded-[2px]', cell.future ? 'bg-transparent' : LEVELS[cell.level], hover?.date === cell.date && 'outline outline-1 outline-foreground')}
                  onMouseEnter={() => !cell.future && setHover(cell)} />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
        <span className="min-h-[1.25rem] flex-1" aria-live="polite">{hover ? cellText(hover) : 'Unità apprese e risposte ai ripassi, per giorno'}</span>
        <span className="flex items-center gap-1" aria-hidden>meno {LEVELS.map(level => <i key={level} className={cn('size-2.5 rounded-[2px]', level)} />)} più</span>
      </div>
    </section>
  )
}

function CustomStatusChips({ lessons }: { lessons: readonly Lesson[] }) {
  const statuses = (useSettings().data?.stati_studio as CustomStudyStatus[] | undefined) ?? []
  const counts = statuses.map(status => ({ status, count: lessons.reduce((n, lesson) => n + (lesson.study_custom?.[status.id] ?? 0), 0) }))
    .filter(entry => entry.count > 0)
  if (!counts.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-meta">
      {counts.map(({ status, count }) => (
        <span key={status.id} className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1">
          <i aria-hidden className={cn('size-2 rounded-full bg-current', status.colore)} />{status.nome} {count}
        </span>
      ))}
    </div>
  )
}

/** Indicatori reali (testa del pannello completo e della selezione). */
export function StudyHeader({ lessons, totals, summary }: { lessons: readonly Lesson[]; totals: Totals; summary?: StudySummary }) {
  const f = summary?.forecast
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-4 max-sm:flex-col max-sm:items-stretch">
        <StudyDonut totals={totals} size={112} className="max-sm:self-center" />
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2.5">
          <Stat label="Lezioni finite" value={totals.finished} of={totals.lessons} />
          <Stat label="Unità apprese" value={totals.learned} of={totals.toStudy}
            note={[totals.learning && `${totals.learning} in apprendimento`, totals.ignored && `${totals.ignored} ignorate`].filter(Boolean).join(' · ') || undefined} />
          <Stat label="Da imparare" value={totals.toLearn} note={totals.lastStudy ? `ultimo studio ${studyDate(totals.lastStudy)}` : undefined} />
          {f?.status === 'ok' && f.eta
            ? <Stat label="Fine prevista" value={etaLabel(f.eta)} note={`${num(f.per_week)} unità a settimana`} tone="success" />
            : <Stat label="Domande da fare" value={totals.pending} of={totals.questions || undefined} />}
        </div>
      </div>
      <UnitsBar totals={totals} />
      <div className="flex flex-wrap gap-3 text-meta text-muted-foreground">
        {([['bg-study-learned', `${totals.learned} apprese`], ['bg-study-learning', `${totals.learning} in apprendimento`], ['bg-study-track', `${totals.toLearn} da imparare`], ['bg-study-ignored', `${totals.ignored} ignorate`]] as const)
          .map(([color, label]) => <span key={color} className="inline-flex items-center gap-1.5"><i aria-hidden className={`size-2 rounded-sm ${color}`} />{label}</span>)}
      </div>
      <CustomStatusChips lessons={lessons} />
    </div>
  )
}

/** Corpo del pannello completo (B) e della scheda Studio della selezione (C). */
export function StudyOverview({ lessons }: { lessons: readonly Lesson[] }) {
  const totals = useMemo(() => studyTotals(lessons), [lessons])
  const summary = useStudySummary(lessons.map(lesson => lesson.id))
  return (
    <div className="flex flex-col gap-4" data-testid="study-overview">
      <StudyHeader lessons={lessons} totals={totals} summary={summary.data} />
      {summary.isError && <Alert tone="danger">{errorMessage(summary.error)}</Alert>}
      {summary.isPending && <div className="h-40 animate-pulse rounded-lg bg-muted" aria-label="Caricamento" />}
      {summary.data && <ForecastCard summary={summary.data} totals={totals} />}
      <LessonsProgress lessons={lessons} />
      {summary.data && <>
        <RecallCard summary={summary.data} lessons={lessons} />
        <StudyHeatmap summary={summary.data} />
      </>}
    </div>
  )
}
