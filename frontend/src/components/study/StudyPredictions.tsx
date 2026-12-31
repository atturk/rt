import { useQueryClient } from '@tanstack/react-query'
import { Brain, Check, ChevronRight, Clock, Compass, Eye, EyeOff, Info, LoaderCircle, Mic, Play, Plus, RotateCcw, SkipForward, Target, Trash2, Type, X } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'

import { errorMessage } from '@/api/client'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { recallKeys, useBatchQuestionStatus, useGenerateForUnits, useRecallQuestions, useRecallTypes, type RecallGenerateType, type StudyUnit } from '@/api/recall'
import { predictionAverage, predictionDate, useForgetPrediction, useSavePrediction, useStudyPredictions, type StudyPrediction } from '@/api/studyPredictions'
import {
  formatDuration, formatEstimate, planKeys, quickSession, RATE_SOURCE, useClearSession, useSetPause, useSetSession, useSkipPause, useStartPause,
  useStudyPlan, useSummarySeen, type StudyPlan, type StudySessionDone, type StudySessionView,
} from '@/api/studySessions'
import { resolveStudyStatus, type CustomStudyStatus } from '@/components/study/studyProgress'
import { Modal } from '@/components/ui/modal'
import { rememberPause } from '@/lib/pauseAlarm'
import { usePreference } from '@/lib/preferences'
import { AnswerComposer } from '@/components/recall/AnswerComposer'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DurationSliders } from '@/components/ui/duration-sliders'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { pickerPanelClass, usePickerPopover } from '@/components/ui/usePickerPopover'
import { openGuide } from '@/lib/guide'
import { cn } from '@/lib/utils'

export const PREDICTIONS_HELP = 'Questa pagina serve per il pretesting e la pianificazione delle sessioni di studio. Clicca per aprire la guida.'

const SCORE_LABELS = [['copertura', 'Copertura'], ['correttezza', 'Correttezza'], ['attinenza', 'Attinenza']] as const

/** Anello di un punteggio da 0 a 100. */
export function ScoreRing({ label, value, size = 26, compact = false }: { label: string; value: number; size?: number; compact?: boolean }) {
  if (compact) {
    // Nelle righe della bussola: anello e numero, il nome nel tooltip (righe tutte alte uguali).
    return (
      <Tooltip content={`${label} ${value}`}>{(trigger) => (
        <span {...trigger} aria-label={`${label} ${value}`} className="inline-flex items-center gap-1 text-meta" data-testid="prediction-score">
          <span aria-hidden className="relative inline-block shrink-0 rounded-full" style={{ width: 20, height: 20, background: `conic-gradient(var(--study-learned) ${value}%, color-mix(in oklch, var(--foreground) 22%, transparent) 0)` }}>
            <span className="absolute inset-[3px] rounded-full bg-background" />
          </span>
          <b className="w-[3ch] font-semibold tabular-nums">{value}</b>
        </span>
      )}</Tooltip>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-meta text-muted-foreground" data-testid="prediction-score">
      <span aria-hidden className="relative inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: `conic-gradient(var(--study-learned) ${value}%, color-mix(in oklch, var(--foreground) 22%, transparent) 0)` }}>
        <span className="absolute inset-[4px] rounded-full bg-background" />
      </span>
      <span>{label} <b className="font-semibold text-foreground">{value}</b></span>
    </span>
  )
}

/** Barre dei punteggi (popup dell'unità). */
export function ScoreBars({ prediction }: { prediction: StudyPrediction }) {
  return (
    <div className="grid gap-2">
      {SCORE_LABELS.map(([key, label]) => (
        <div key={key} className="flex items-center gap-2.5 text-meta">
          <span className="w-24 text-muted-foreground">{label}</span>
          <span className="relative h-1.5 flex-1 rounded-full bg-study-track" aria-hidden>
            <span className="absolute inset-y-0 left-0 rounded-full bg-study-learned" style={{ width: `${prediction.scores[key]}%` }} />
          </span>
          <b className="w-7 text-right font-semibold">{prediction.scores[key]}</b>
        </div>
      ))}
    </div>
  )
}

/**
 * Prima pagina dello Studio di una lezione (la bussola): i titoli delle unità con il loro stato,
 * la stima del tempo di lettura e la previsione dello studente. Qui si fissa la sessione (un
 * tratto continuo di unità da studiare senza pause, con la pausa in fondo), si avvia la pausa e
 * si legge il riepilogo della lezione finita.
 */
export function StudyPredictions({ lessonId, title, materia, units, customStatuses = [], onStart }: {
  lessonId: number
  title: string
  materia?: string
  units: StudyUnit[]
  customStatuses?: CustomStudyStatus[]
  onStart: (unitId?: string) => void
}) {
  const navigate = useNavigate()
  const predictions = useStudyPredictions(lessonId)
  const planQuery = useStudyPlan(lessonId)
  const plan = planQuery.data
  const setSession = useSetSession(lessonId)
  const clearSession = useClearSession(lessonId)
  const summarySeen = useSummarySeen(lessonId)
  const [quickMinutes] = usePreference('study.sessione-minuti', 45)
  const [pauseDefault] = usePreference('study.pausa-minuti', 10)
  const [anchor, setAnchor] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [testing, setTesting] = useState<string[] | null>(null)
  const saved = predictions.data?.units ?? {}
  const done = units.filter((u) => saved[u.id])
  const average = done.length ? Math.round(done.reduce((sum, u) => sum + predictionAverage(saved[u.id]), 0) / done.length) : null
  const estimates = plan?.estimates ?? {}
  const studied = plan?.studied ?? {}
  const studiedTotal = Object.values(studied).reduce((a, b) => a + b, 0)
  const rateNote = plan ? `${RATE_SOURCE[plan.rate.source]}, ${Math.round(plan.rate.wpm)} parole/min` : ''
  // Una sessione finita con la pausa da fare non si modifica più: un clic ne fissa una nuova.
  const session = plan?.session ?? null
  const editable = session && !session.completed_at ? session : null
  const ids = units.map((u) => u.id)
  const sessionIds = new Set(session?.unit_ids ?? [])
  const excluded = new Set(session?.excluded_unit_ids ?? [])
  const doneIds = new Set(session?.done_unit_ids ?? [])
  const first = editable ? ids.indexOf(editable.unit_ids[0]) : -1
  const last = editable ? ids.indexOf(editable.unit_ids[editable.unit_ids.length - 1]) : -1
  const skippedStatuses = useMemo(() => new Set(['appreso', 'ignorata', ...customStatuses.filter((s) => s.salta).map((s) => s.id)]), [customStatuses])
  const error = setSession.error ?? clearSession.error ?? planQuery.error

  // Il riepilogo aperto una volta basta: la bussola torna normale.
  const seenOnce = useRef(false)
  useEffect(() => {
    if (plan?.compass !== 'riepilogo' || seenOnce.current) return
    seenOnce.current = true
    summarySeen.mutate(undefined)
  }, [plan?.compass, summarySeen])
  useEffect(() => {
    if (anchor === null) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAnchor(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [anchor])

  const fix = (a: number, b: number) => {
    const [from, to] = a <= b ? [a, b] : [b, a]
    setAnchor(null)
    setSession.mutate({ first: ids[from], last: ids[to], pauseMinutes: editable ? null : pauseDefault })
  }
  const pick = (i: number, shift: boolean) => {
    if (editable) {
      // Con una sessione fissata un clic sposta il bordo più vicino.
      if (i < first) return fix(i, last)
      if (i > last) return fix(first, i)
      if (shift || i - first > last - i) return fix(first, i)
      return fix(i, last)
    }
    if (anchor === null) return setAnchor(i)
    fix(anchor, i)
  }
  const minutesBetween = (a: number, b: number) => {
    const [from, to] = a <= b ? [a, b] : [b, a]
    return ids.slice(from, to + 1).reduce((sum, id) => sum + (skippedStatuses.has(units[ids.indexOf(id)].status ?? '') ? 0 : estimates[id] ?? 0), 0)
  }
  // «4 selezionate · 15 rimanenti»: unità da studiare dentro e fuori l'intervallo (apprese e ignorate non contano).
  const toStudy = units.map((u) => !skippedStatuses.has(u.status ?? ''))
  const countsBetween = (a: number, b: number) => {
    const [from, to] = a <= b ? [a, b] : [b, a]
    const picked = toStudy.slice(from, to + 1).filter(Boolean).length
    return `${picked === 1 ? '1 selezionata' : `${picked} selezionate`} · ${toStudy.filter(Boolean).length - picked} rimanenti`
  }
  const targetLabel = (i: number) => {
    if (editable) {
      if (i < first) return `Sposta qui l’inizio della sessione · ${formatEstimate(minutesBetween(i, last))} · ${countsBetween(i, last)}`
      if (i > last) return `Sposta qui la fine della sessione · ${formatEstimate(minutesBetween(first, i))} · ${countsBetween(first, i)}`
      const [a, b] = i - first > last - i ? [first, i] : [i, last]
      return `Sposta qui ${i - first > last - i ? 'la fine' : 'l’inizio'} della sessione · ${formatEstimate(minutesBetween(a, b))} · ${countsBetween(a, b)}`
    }
    if (anchor === null) return 'Inizio della sessione'
    if (i === anchor) return `Sessione di un’unità · ${formatEstimate(minutesBetween(i, i))} · ${countsBetween(i, i)}`
    return `${i > anchor ? 'Fine' : 'Inizio'} della sessione · ${formatEstimate(minutesBetween(anchor, i))} · ${countsBetween(anchor, i)}`
  }
  const quick = () => {
    const range = quickSession(units.map((u) => ({ id: u.id, skipped: skippedStatuses.has(u.status ?? '') })), estimates, quickMinutes)
    if (range) setSession.mutate({ first: range.first, last: range.last, pauseMinutes: pauseDefault })
  }
  const nextUnit = session ? session.unit_ids.find((id) => !doneIds.has(id) && !excluded.has(id)) ?? session.unit_ids[0] : undefined
  const previewFrom = anchor !== null && hover !== null ? Math.min(anchor, hover) : -1
  const previewTo = anchor !== null && hover !== null ? Math.max(anchor, hover) : -1
  const lastInSession = session ? session.unit_ids[session.unit_ids.length - 1] : null
  // Pause partite in sessioni già chiuse: restano come riga leggera dopo l'ultima unità (l'ultima per unità).
  const pastPauses = new Map<string, StudySessionDone>()
  for (const h of plan?.history ?? []) {
    const last = h.unit_ids[h.unit_ids.length - 1]
    if (h.pause && last) pastPauses.set(last, h)
  }
  const rangeLabel = (list: string[]) => list.length > 1 ? `${list[0]}–${list[list.length - 1]}` : list[0] ?? ''

  return (
    <section aria-labelledby="study-predictions-title" data-testid="study-predictions" className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Tooltip content={PREDICTIONS_HELP}>
            {(trigger) => (
              <button {...trigger} type="button" aria-label="Cos’è questa pagina" data-testid="study-predictions-help" onClick={() => openGuide('bussola', navigate)}
                className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-accent text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring">
                <Compass className="size-5" aria-hidden />
              </button>
            )}
          </Tooltip>
          <h2 id="study-predictions-title" className="min-w-0 text-heading font-semibold leading-snug">{title}</h2>
        </div>
        <div className="flex items-center gap-3 text-meta text-muted-foreground">
          {studiedTotal >= 60 && (
            <Tooltip content={`Tempo di studio misurato · ${formatDuration(studiedTotal / Object.keys(studied).length)} in media per unità`}>{(trigger) => (
              <span {...trigger} className="inline-flex items-center gap-1" data-testid="study-predictions-studied"><Clock className="size-3.5" aria-hidden />{formatDuration(studiedTotal)}</span>
            )}</Tooltip>
          )}
          {average !== null && <span data-testid="study-predictions-summary">{done.length} di {units.length} previste · media {average}</span>}
          {!session && <Button variant="outline" onClick={() => onStart()} data-testid="study-predictions-start">Inizia lo studio<ChevronRight aria-hidden /></Button>}
        </div>
      </div>
      {plan?.lesson_complete && <LessonSummary lessonId={lessonId} plan={plan} average={average} predicted={done.length} rangeLabel={rangeLabel} />}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-2.5" data-testid="study-session-bar">
        <Target className="size-[18px] shrink-0 text-success" aria-hidden />
        <span className="min-w-0 flex-1 text-body" data-testid="study-session-text">
          {session ? (
            <><b className="font-semibold">Sessione</b> · {rangeLabel(session.unit_ids)} · {formatEstimate(session.estimate_minutes)}
              {session.pause_minutes ? `, poi ${session.pause_minutes} min di pausa` : ''}
              {!session.completed_at && <span className="text-muted-foreground"> · fine verso {endTime(session.estimate_minutes - session.active_seconds / 60)}</span>}</>
          ) : anchor !== null ? (
            <span className="text-muted-foreground">Scegli l’ultima unità della sessione</span>
          ) : (
            <span className="text-muted-foreground">Nessuna sessione</span>
          )}
        </span>
        {session ? (
          <div className="flex items-center gap-1">
            {!session.completed_at && nextUnit && <IconButton label="Inizia la sessione" icon={Play} variant="solid" onClick={() => onStart(nextUnit)} data-testid="study-session-start" />}
            <IconButton label="Chiudi la sessione" icon={X} onClick={() => clearSession.mutate(undefined)} data-testid="study-session-clear" />
          </div>
        ) : anchor !== null ? (
          <IconButton label="Annulla · Esc" icon={X} onClick={() => setAnchor(null)} data-testid="study-session-cancel" />
        ) : (
          <IconButton label={`Sessione da ~${quickMinutes} min`} icon={Target} onClick={quick} unavailable={plan ? null : 'Carico le stime…'} data-testid="study-session-quick" />
        )}
      </div>
      {plan && plan.history.length > 0 && !plan.lesson_complete && (
        <ol className="grid gap-1 text-meta text-muted-foreground" data-testid="study-sessions-done">
          {plan.history.map((h, n) => (
            <li key={h.id ?? n} className="flex items-center gap-2 px-1">
              {h.interrupted
                ? <Tooltip content="Chiusa prima della fine">{(trigger) => <span {...trigger} className="inline-flex"><Clock className="size-4" aria-label="Chiusa prima della fine" /></span>}</Tooltip>
                : <Check className="size-4 text-success" aria-hidden />}
              <span className="flex-1">Sessione {n + 1} · {rangeLabel(h.unit_ids)}{endedLabel(h) && ` · ${endedLabel(h)}`}</span>
              <span>
                <Tooltip content={sessionSpan(h)} disabled={!sessionSpan(h)}>{(trigger) => (
                  <b {...trigger} tabIndex={sessionSpan(h) ? 0 : undefined} className="font-semibold text-foreground" data-testid="session-done-time">{formatDuration(h.active_seconds)}</b>
                )}</Tooltip> (stima {formatEstimate(h.estimate_minutes ?? 0)})
              </span>
            </li>
          ))}
        </ol>
      )}
      {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
      <ol className="overflow-hidden rounded-xl border" onMouseLeave={() => setHover(null)}>
        {units.map((unit, i) => {
          const inside = sessionIds.has(unit.id)
          return (
            <Fragment key={unit.id}>
              <PredictionRow
                lessonId={lessonId}
                unit={unit}
                prediction={saved[unit.id]}
                status={resolveStudyStatus(unit.status ?? 'da-imparare', customStatuses)}
                inside={inside}
                excluded={excluded.has(unit.id)}
                preview={i >= previewFrom && i <= previewTo}
                anchored={anchor === i}
                // Con una sessione fissata le previsioni si fanno solo sulle sue unità.
                canPredict={!session || inside}
                minutes={estimates[unit.id]}
                studied={studied[unit.id]}
                rateNote={rateNote}
                targetLabel={targetLabel(i)}
                onTarget={(shift) => pick(i, shift)}
                onHover={() => setHover(i)}
              />
              {pastPauses.has(unit.id) && <PastPauseRow lessonId={lessonId} entry={pastPauses.get(unit.id)!} />}
              {session && unit.id === lastInSession && (
                <PauseRow lessonId={lessonId} session={session} onTest={() => setTesting(session.unit_ids.filter((id) => !excluded.has(id)))} />
              )}
            </Fragment>
          )
        })}
      </ol>
      {testing && <TestSession lessonId={lessonId} materia={materia} unitIds={testing} onClose={() => setTesting(null)} />}
    </section>
  )
}

/** «15:43 – 16:45 · 63 min dall'inizio alla fine»: l'intervallo vero della sessione, oltre al tempo contato. */
function sessionSpan(h: { started_at?: string | null; created_at?: string | null; completed_at?: string | null; closed_at?: string | null }) {
  const from = h.started_at ?? h.created_at
  const to = h.completed_at ?? h.closed_at
  if (!from || !to) return ''
  const a = new Date(from), b = new Date(to)
  const time = (d: Date) => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  const minutes = Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000))
  return `${time(a)} – ${time(b)} · ${minutes} min dall'inizio alla fine`
}

/** «verso le 00:45»: l'ora in cui finisce la sessione partendo adesso. */
/** «finita alle 07:08», «chiusa ieri alle 22:10», «finita il 27/12». */
function endedLabel(h: { completed_at?: string | null; closed_at?: string | null; interrupted?: boolean }) {
  const iso = h.completed_at ?? h.closed_at
  if (!iso) return ''
  const at = new Date(iso)
  const verb = h.interrupted ? 'chiusa' : 'finita'
  const time = at.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return `${verb} alle ${time}`
  if (days === 1) return `${verb} ieri alle ${time}`
  return `${verb} il ${at.toLocaleDateString('it-IT', { day: 'numeric', month: 'numeric' })}`
}

function endTime(minutes: number) {
  const now = new Date()
  const at = new Date(now.getTime() + Math.max(0, minutes) * 60_000)
  const time = at.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return `le ${time}`
  if (days === 1) return `domani alle ${time}`
  return `il ${at.toLocaleDateString('it-IT', { day: 'numeric', month: 'numeric' })} alle ${time}`
}

function PredictionRow({ lessonId, unit, prediction, status, inside, excluded, preview, anchored, canPredict, minutes, rateNote, targetLabel, onTarget, onHover, studied }: {
  lessonId: number
  unit: StudyUnit
  prediction?: StudyPrediction
  status: ReturnType<typeof resolveStudyStatus>
  inside: boolean
  excluded: boolean
  preview: boolean
  anchored: boolean
  canPredict: boolean
  minutes?: number
  rateNote: string
  targetLabel: string
  onTarget: (shift: boolean) => void
  onHover: () => void
  /** Secondi di studio misurati su questa unità. */
  studied?: number
}) {
  const save = useSavePrediction(lessonId)
  const forget = useForgetPrediction(lessonId)
  const [editing, setEditing] = useState<null | 'text' | 'voice'>(null)
  const [text, setText] = useState('')
  const [usedVoice, setUsedVoice] = useState(false)
  const [showText, setShowText] = useState(false)
  const open = (mode: 'text' | 'voice') => { setText(''); setUsedVoice(mode === 'voice'); setEditing(mode); setShowText(false); save.reset() }
  const submit = () => {
    if (!text.trim()) return
    save.mutate({ unitId: unit.id, text, isVoice: usedVoice }, { onSuccess: () => setEditing(null) })
  }
  const learning = (unit.status ?? 'da-imparare') === 'da-imparare'
  return (
    <li
      className={cn('border-b border-l-2 border-l-transparent last:border-b-0', (editing || showText) && 'bg-muted/40', inside && 'border-l-success/70', preview && 'bg-accent/40', excluded && 'opacity-55')}
      data-testid="prediction-row" data-unit-id={unit.id} data-in-session={inside || undefined} onMouseEnter={onHover}
    >
      <div className="flex items-center gap-x-3 gap-y-1 py-2 pl-2.5 pr-4 max-sm:flex-wrap">
        <Tooltip content={status.label}>{(trigger) => (
          <span {...trigger} aria-label={status.label} className={cn('h-7 w-1 shrink-0 rounded-full bg-current', status.className, learning && 'opacity-35')} data-testid="prediction-status" />
        )}</Tooltip>
        <IconButton
          label={targetLabel}
          icon={Target}
          onMouseDown={(e: React.MouseEvent) => { if (e.shiftKey) e.preventDefault() }}
          onClick={(e: React.MouseEvent) => onTarget(e.shiftKey)}
          className={cn('size-8 min-w-8', inside || anchored ? 'text-success' : 'text-muted-foreground/60 hover:text-foreground')}
          active={anchored}
          data-testid="session-target"
        />
        <span className="-ml-1.5 -mr-1 w-8 shrink-0 text-meta tabular-nums text-muted-foreground">{unit.id}</span>
        <span
          tabIndex={0}
          className="min-w-0 flex-1 truncate wrap-anywhere text-body hover:whitespace-normal focus-visible:whitespace-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:basis-16"
          data-testid="prediction-title"
        >{unit.title}</span>
        <div className="ml-auto flex shrink-0 items-center gap-2 empty:hidden" data-testid="prediction-actions">
        {minutes != null && !excluded && (
          <Tooltip content={studied && studied >= 60 ? `Studiata ${formatDuration(studied)} · stima ${formatEstimate(minutes)}, ${rateNote}` : rateNote}>{(trigger) => (
            <span {...trigger} className="shrink-0 whitespace-nowrap text-meta text-muted-foreground" data-testid="prediction-minutes">
              {studied && studied >= 60 ? <><span className="text-foreground" data-testid="prediction-studied">{formatDuration(studied)}</span> / {formatEstimate(minutes)}</> : formatEstimate(minutes)}
            </span>
          )}</Tooltip>
        )}
        {editing && prediction && !save.isPending && (
          <IconButton
            label="Dimentica la previsione"
            icon={Trash2}
            onClick={() => forget.mutate(unit.id, { onSuccess: () => setEditing(null) })}
            unavailable={forget.isPending ? 'Dimentico…' : null}
            className="text-muted-foreground hover:text-danger"
            data-testid="prediction-forget"
          />
        )}
        {save.isPending ? (
          <span role="status" className="inline-flex items-center gap-2 text-meta text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Confronto…</span>
        ) : prediction && !editing ? (
          <div className="flex shrink-0 items-center gap-2">
            {SCORE_LABELS.map(([key, label]) => <ScoreRing key={key} compact label={label} value={prediction.scores[key]} />)}
            <IconButton label={showText ? 'Nascondi la previsione' : 'Vedi la previsione'} icon={showText ? EyeOff : Eye} aria-expanded={showText} onClick={() => setShowText((v) => !v)} data-testid="prediction-show" />
            <IconButton label="Rifai la previsione" icon={RotateCcw} onClick={() => open('text')} data-testid="prediction-redo" />
          </div>
        ) : !editing && canPredict && !excluded ? (
          <div className="flex items-center gap-1">
            <IconButton label="Previsione a voce" icon={Mic} onClick={() => open('voice')} data-testid="prediction-voice" />
            <IconButton label="Scrivi la previsione" icon={Type} onClick={() => open('text')} data-testid="prediction-write" />
          </div>
        ) : null}
        </div>
      </div>
      {prediction && showText && !editing && (
        <div className="grid gap-1.5 pb-3.5 pl-[104px] pr-4 max-md:pl-4" data-testid="prediction-text">
          <span className="text-meta text-muted-foreground">La tua previsione · {predictionDate(prediction)}</span>
          <p className="whitespace-pre-wrap text-body">{prediction.text}</p>
        </div>
      )}
      {editing && (
        <div className="pb-3.5 pl-[104px] pr-4 max-md:pl-4">
          <AnswerComposer
            lessonId={lessonId}
            resetKey={unit.id}
            value={text}
            onChange={setText}
            onTranscribed={() => setUsedVoice(true)}
            onSubmit={submit}
            busy={save.isPending}
            rows={3}
            autoRecord={editing === 'voice'}
            placeholder="Cosa pensi che tratti questa unità?"
            ariaLabel={`Previsione per ${unit.title}`}
            submitLabel="Confronta"
            submitSize="sm"
            submitShortcut="⌘Invio"
            textareaTestId="prediction-input"
            submitTestId="prediction-submit"
            extraRight={<Button variant="ghost" size="sm" onClick={() => setEditing(null)} className="text-muted-foreground">Annulla</Button>}
          />
          {save.isError && <Alert tone="danger" className="mt-2">{errorMessage(save.error)}</Alert>}
        </div>
      )}
    </li>
  )
}

/** Conto alla rovescia «07:42» fino a ends. */
function useCountdown(ends?: string | null) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ends) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ends])
  if (!ends) return null
  const left = Math.max(0, Math.round((new Date(ends).getTime() - now) / 1000))
  return { left, text: `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}` }
}

/** La pausa in fondo alla sessione: minuti modificabili, poi pronta (gialla), in corso, fatta. */
/** Pausa di una sessione già chiusa: in corso col suo conto alla rovescia, o finita/saltata, in piccolo. */
function PastPauseRow({ lessonId, entry }: { lessonId: number; entry: StudySessionDone }) {
  const pause = entry.pause!
  const skip = useSkipPause(lessonId)
  const client = useQueryClient()
  const running = pause.state === 'running'
  const countdown = useCountdown(running ? pause.ends_at : null)
  const finished = countdown?.left === 0
  useEffect(() => {
    if (running && pause.ends_at) rememberPause({ lessonId, endsAt: pause.ends_at })
  }, [running, pause.ends_at, lessonId])
  useEffect(() => {
    if (finished) void client.invalidateQueries({ queryKey: planKeys.lesson(lessonId) })
  }, [finished, client, lessonId])
  const at = (iso?: string | null) => iso ? new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <li className={cn('border-b border-l-2 border-l-transparent last:border-b-0', running && 'bg-study-pause/25')} data-testid="past-pause" data-state={pause.state}>
      <div className="flex items-center gap-2 py-1 pl-[58px] pr-4 text-meta text-muted-foreground">
        <Clock className="size-3.5 shrink-0" aria-hidden />
        {running ? (
          <span className="flex-1">Pausa · <b className="font-semibold tabular-nums text-foreground" role="timer" aria-label="Pausa: tempo rimasto">{countdown?.text}</b></span>
        ) : pause.state === 'done' ? (
          <span className="flex-1">Pausa di {pause.minutes} min · finita alle {at(pause.ended_at ?? pause.ends_at)}</span>
        ) : (
          <span className="flex-1">Pausa saltata alle {at(pause.ended_at)}</span>
        )}
        {running && <IconButton label="Salta la pausa" icon={SkipForward} className="size-7 min-w-7 [&_svg]:size-3.5"
          onClick={() => skip.mutate(entry.id ?? undefined, { onSuccess: () => rememberPause(null) })} data-testid="past-pause-skip" />}
      </div>
    </li>
  )
}

function PauseRow({ lessonId, session, onTest }: { lessonId: number; session: StudySessionView; onTest: () => void }) {
  const setPause = useSetPause(lessonId)
  const start = useStartPause(lessonId)
  const skip = useSkipPause(lessonId)
  const client = useQueryClient()
  const state = session.pause?.state
  const countdown = useCountdown(state === 'running' ? session.pause?.ends_at : null)
  const [localDuration, setLocalDuration] = useState<{ sessionId: string; seconds: number; savedMinutes: number } | null>(null)
  const savedMinutes = session.pause_minutes ?? 0
  const pauseSeconds = localDuration?.sessionId === session.id && localDuration.savedMinutes === savedMinutes
    ? localDuration.seconds
    : savedMinutes * 60
  const hasLocalSeconds = pauseSeconds % 60 !== 0
  const finished = countdown?.left === 0
  useEffect(() => {
    if (state === 'running' && session.pause?.ends_at) rememberPause({ lessonId, endsAt: session.pause.ends_at })
  }, [state, session.pause?.ends_at, lessonId])
  useEffect(() => {
    if (finished) void client.invalidateQueries({ queryKey: planKeys.lesson(lessonId) })
  }, [finished, client, lessonId])
  const error = setPause.error ?? start.error ?? skip.error
  const yellow = state === 'ready' || state === 'running'
  const commitDuration = (seconds: number) => {
    // L'endpoint della pausa accetta solo minuti interi.
    if (seconds % 60 !== 0) {
      setLocalDuration({ sessionId: session.id, seconds, savedMinutes })
    } else {
      setLocalDuration(null)
      if (seconds / 60 !== savedMinutes) setPause.mutate(seconds / 60)
    }
  }
  return (
    <li className={cn('border-b border-l-2 border-l-success/70 last:border-b-0', yellow && 'bg-study-pause text-study-pause-foreground')} data-testid="session-pause" data-state={state ?? 'waiting'}>
      <div className="flex items-center gap-2.5 py-1.5 pl-[58px] pr-4 text-body">
        <Clock className="size-4 shrink-0" aria-hidden />
        {state === 'running' ? (
          <b className="flex-1 font-semibold tabular-nums" role="timer" aria-label="Pausa: tempo rimasto" data-testid="session-pause-countdown">{countdown?.text}</b>
        ) : session.pause_minutes ? (
          <div className={cn('flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1', !yellow && 'text-muted-foreground')}>
            <span>Pausa</span>
            <PauseDurationPicker value={pauseSeconds} onApply={commitDuration} disabled={setPause.isPending || start.isPending} />
            {hasLocalSeconds && <span className="text-xs">I secondi non sono ancora salvati.</span>}
          </div>
        ) : (
          <span className="flex-1 text-muted-foreground">Senza pausa</span>
        )}
        <div className="flex items-center gap-1">
          {state === 'ready' && <>
            <IconButton label="Mettimi alla prova sulla sessione" icon={Brain} onClick={onTest} className="hover:bg-black/10" data-testid="session-test" />
            <IconButton label="Inizia la pausa" icon={Play} onClick={() => start.mutate(undefined)}
              unavailable={hasLocalSeconds ? 'Scegli una durata in minuti interi' : null} disabled={setPause.isPending || start.isPending}
              className="bg-study-pause-foreground text-study-pause hover:bg-study-pause-foreground/90" data-testid="session-pause-start" />
          </>}
          {state === 'running' && <IconButton label="Salta la pausa" icon={SkipForward} onClick={() => skip.mutate(undefined, { onSuccess: () => rememberPause(null) })} className="hover:bg-black/10" data-testid="session-pause-skip" />}
          {state !== 'running' && (session.pause_minutes
            ? <IconButton label="Togli la pausa" icon={X} onClick={() => commitDuration(0)} className={yellow ? 'hover:bg-black/10' : undefined} data-testid="session-pause-remove" />
            : <IconButton label="Aggiungi la pausa" icon={Plus} onClick={() => setPause.mutate(10)} data-testid="session-pause-add" />)}
        </div>
      </div>
      {error && <Alert tone="danger" className="mx-4 mb-2">{errorMessage(error)}</Alert>}
    </li>
  )
}

function PauseDurationPicker({ value, onApply, disabled }: { value: number; onApply: (seconds: number) => void; disabled?: boolean }) {
  const { open, root, panel, host, id, style, close, setOpen } = usePickerPopover(false, !disabled)
  const [draft, setDraft] = useState(value)
  const minutes = Math.floor(value / 60)
  const seconds = value % 60
  useLayoutEffect(() => {
    if (open && style.visibility !== 'hidden') panel.current?.focus({ preventScroll: true })
  }, [open, panel, style.visibility])

  return (
    <div ref={root} className="shrink-0">
      <Button variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs tabular-nums text-foreground"
        data-menu-anchor="" data-testid="session-pause-minutes" aria-label={`Durata della pausa, ${minutes} minuti e ${seconds} secondi`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
        onClick={() => { if (open) close(true); else { setDraft(value); setOpen(true) } }}>
        {minutes}:{String(seconds).padStart(2, '0')}
        <ChevronRight className="!size-3 rotate-90" aria-hidden />
      </Button>
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label="Durata della pausa" tabIndex={-1} style={style}
          className={cn(pickerPanelClass, 'w-52 p-3 outline-none')}
          onKeyDown={event => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close(true)
          }}>
          <DurationSliders value={draft} onChange={setDraft} maxMinutes={180} />
          <div className="mt-2 flex justify-end border-t pt-2">
            <Button size="sm" disabled={draft > 180 * 60} onClick={() => { close(true); onApply(draft) }}>Applica</Button>
          </div>
        </div>, host,
      )}
    </div>
  )
}

/** Riepilogo della lezione finita: sessioni con tempo vero e stima, pause, previsioni. */
function LessonSummary({ lessonId, plan, average, predicted, rangeLabel }: {
  lessonId: number
  plan: StudyPlan
  average: number | null
  predicted: number
  rangeLabel: (ids: string[]) => string
}) {
  const navigate = useNavigate()
  const pauses = plan.history.filter((h) => h.pause_done)
  const pauseMinutes = pauses.reduce((sum, h) => sum + (h.pause_minutes ?? 0), 0)
  return (
    <div className="grid gap-3 rounded-xl border p-4" data-testid="study-lesson-summary">
      <div className="flex items-center gap-2.5">
        <Check className="size-5 text-success" aria-hidden />
        <b className="flex-1 text-body font-semibold">Lezione finita</b>
        <IconButton label="Ripassa la lezione" icon={Brain} onClick={() => navigate(`/lezioni/${lessonId}/sessione`)} data-testid="study-summary-review" />
      </div>
      {plan.history.length > 0 ? (
        <table className="w-full text-meta">
          <thead className="text-muted-foreground"><tr><th className="text-left font-normal" /><th className="text-left font-normal">Tempo vero</th><th className="text-left font-normal">Stima</th><th className="text-left font-normal">Giorno</th></tr></thead>
          <tbody>
            {plan.history.map((h, n) => (
              <tr key={h.id ?? n}>
                <td className="py-0.5">Sessione {n + 1} · {rangeLabel(h.unit_ids)}</td>
                <td><b className="font-semibold">{formatDuration(h.active_seconds)}</b></td>
                <td className="text-muted-foreground">{formatEstimate(h.estimate_minutes ?? 0)}</td>
                <td className="text-muted-foreground">{(h.completed_at ?? h.closed_at) ? new Date((h.completed_at ?? h.closed_at)!).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' }) : ''}</td>
              </tr>
            ))}
            {pauses.length > 0 && <tr><td className="py-0.5">Pause</td><td><b className="font-semibold">{pauses.length} · {pauseMinutes} min</b></td><td /><td /></tr>}
          </tbody>
        </table>
      ) : null}
      {average !== null && <span className="text-meta text-muted-foreground">Previsioni: {predicted} · media {average}</span>}
    </div>
  )
}

const MIXED = 'miste'

/** «Mettimi alla prova sulla sessione»: ripasso sulle sue domande o, se non ce ne sono, scelta del tipo da generare. */
function TestSession({ lessonId, materia, unitIds, onClose }: { lessonId: number; materia?: string; unitIds: string[]; onClose: () => void }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const questions = useRecallQuestions(lessonId, false)
  const types = useRecallTypes(lessonId, materia)
  const batch = useBatchQuestionStatus(lessonId)
  const generate = useGenerateForUnits(lessonId)
  const [choice, setChoice] = useState<string>(MIXED)
  const [jobId, setJobId] = useState<string | null>(null)
  const job = useJobStatus(jobId)
  const inside = useMemo(() => new Set(unitIds), [unitIds])
  const matching = useMemo(() => (questions.data?.questions ?? []).filter((q) => q.unit_ids.length > 0 && q.unit_ids.every((u) => inside.has(u))), [questions.data, inside])
  const started = useRef(false)
  const review = useCallback(async (list: string[]) => {
    if (started.current || !list.length) return
    started.current = true
    await batch.mutateAsync({ questionIds: list, status: 'pending' })
    navigate(`/lezioni/${lessonId}/sessione?domande=${encodeURIComponent(list.join(','))}`)
  }, [batch, lessonId, navigate])
  // Ci sono già domande sulla sessione: si parte subito.
  useEffect(() => {
    if ((!jobId || jobFinished(job.data)) && matching.length) void review(matching.map((q) => q.id))
  }, [jobId, job.data, matching, review])
  const done = jobFinished(job.data)
  useEffect(() => {
    if (!done || job.data?.state !== 'succeeded') return
    void client.invalidateQueries({ queryKey: recallKeys.all(lessonId) })
  }, [done, job.data?.state, client, lessonId])
  const options = [
    { id: 'quiz', nome: 'Quiz' }, { id: 'mirata', nome: 'Mirate' }, { id: MIXED, nome: 'Miste', tip: 'Quiz e mirate' },
    { id: 'vasta', nome: 'Vasta', tip: 'Una sola vasta su tutte le unità della sessione' },
  ]
  const custom = (types.data ?? []).filter((t) => t.custom && t.available)
  const generating = Boolean(jobId) && !done
  const failed = job.data?.state === 'failed'
  const empty = done && job.data?.state === 'succeeded' && !matching.length
  return (
    <Modal open onClose={onClose} testId="session-test-dialog" compact
      title={questions.isPending || matching.length ? 'Preparo il ripasso…' : 'Nessuna domanda sulla sessione'}
      actions={<>
        <Button variant="ghost" onClick={onClose}>Annulla</Button>
        {!questions.isPending && !matching.length && (
          <Button
            disabled={generating || generate.isPending}
            onClick={() => generate.mutate({ unitIds, qtype: choice === MIXED ? null : choice as RecallGenerateType, wholeSet: true }, { onSuccess: (accepted) => setJobId(accepted.job_id) })}
            data-testid="session-test-generate"
          >Genera e inizia</Button>
        )}
      </>}>
      <div className="grid gap-3">
        <p className="text-meta text-muted-foreground">{unitIds.join(' · ')}</p>
        {!questions.isPending && !matching.length && (
          <div className="grid gap-2" role="radiogroup" aria-label="Tipo di domande">
            {options.map((o) => <TypeOption key={o.id} id={o.id} name={o.nome} tip={o.tip} checked={choice === o.id} onPick={setChoice} />)}
            {custom.length > 0 && <span className="mt-1 text-meta uppercase tracking-wide text-muted-foreground">Tipi della materia</span>}
            {custom.map((t) => <TypeOption key={t.id} id={t.id} name={t.nome} checked={choice === t.id} onPick={setChoice} />)}
          </div>
        )}
        {generating && <p role="status" className="inline-flex items-center gap-2 text-meta text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Genero le domande…</p>}
        {failed && <Alert tone="danger">{job.data?.error_message || job.data?.error || 'Generazione non riuscita.'}</Alert>}
        {empty && <Alert tone="warning">Il modello non ha proposto domande su queste unità.</Alert>}
        {(generate.error ?? batch.error) && <Alert tone="danger">{errorMessage(generate.error ?? batch.error)}</Alert>}
      </div>
    </Modal>
  )
}

function TypeOption({ id, name, tip, checked, onPick }: { id: string; name: string; tip?: string; checked: boolean; onPick: (id: string) => void }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-body', checked && 'border-accent-foreground/60 bg-accent/40')}>
      <input type="radio" name="session-test-type" value={id} checked={checked} onChange={() => onPick(id)} className="accent-current" />
      <span className="flex-1">{name}</span>
      {tip && <Tooltip content={tip}>{(trigger) => <span {...trigger} tabIndex={0} aria-label={tip} className="text-muted-foreground"><Info className="size-4" aria-hidden /></span>}</Tooltip>}
    </label>
  )
}

/**
 * «Ora dillo tu» (facoltativo, Impostazioni › Aspetto e lettura): a fine unità lo studente racconta a
 * memoria cosa ha letto; i punteggi si confrontano con la previsione, se c'era.
 */
export function RecallAfterUnit({ lessonId, unitId, prediction, recall }: {
  lessonId: number
  unitId: string
  prediction?: StudyPrediction
  recall?: StudyPrediction
}) {
  const save = useSavePrediction(lessonId)
  const [editing, setEditing] = useState<null | 'text' | 'voice'>(null)
  const [text, setText] = useState('')
  const [usedVoice, setUsedVoice] = useState(false)
  const open = (mode: 'text' | 'voice') => { setText(''); setUsedVoice(mode === 'voice'); setEditing(mode); save.reset() }
  const submit = () => {
    if (!text.trim()) return
    save.mutate({ unitId, text, isVoice: usedVoice, kind: 'richiamo' }, { onSuccess: () => setEditing(null) })
  }
  return (
    <section aria-label="Ora dillo tu" data-testid="recall-after-unit" className="mt-8 grid gap-3 rounded-xl border border-dashed p-4">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-body font-semibold">Ora dillo tu</b>
        <Tooltip content="A testo chiuso, racconta cosa ricordi di questa unità. RT lo confronta con il testo e, se l’avevi fatta, con la tua previsione." openOnClick>
          {(trigger) => <button {...trigger} type="button" aria-label="Cos’è «Ora dillo tu»" className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"><Info className="size-4" aria-hidden /></button>}
        </Tooltip>
        <span className="flex-1" />
        {save.isPending ? (
          <span role="status" className="inline-flex items-center gap-2 text-meta text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Confronto…</span>
        ) : !editing && (
          <div className="flex items-center gap-1">
            {recall && <IconButton label="Rifai il racconto" icon={RotateCcw} onClick={() => open('text')} data-testid="recall-after-redo" />}
            {!recall && <IconButton label="Racconta a voce" icon={Mic} onClick={() => open('voice')} data-testid="recall-after-voice" />}
            {!recall && <IconButton label="Scrivi" icon={Type} onClick={() => open('text')} data-testid="recall-after-write" />}
          </div>
        )}
      </div>
      {recall && !editing && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-meta" data-testid="recall-after-scores">
          {SCORE_LABELS.map(([key, label]) => {
            const delta = prediction ? recall.scores[key] - prediction.scores[key] : null
            return (
              <span key={key} className="inline-flex items-center gap-1.5">
                <ScoreRing label={label} value={recall.scores[key]} />
                {delta !== null && <span className={cn(delta >= 0 ? 'text-success' : 'text-danger')}>{delta >= 0 ? '+' : '−'}{Math.abs(delta)}</span>}
              </span>
            )
          })}
          {prediction && <span className="text-muted-foreground">rispetto alla previsione</span>}
        </div>
      )}
      {editing && (
        <AnswerComposer
          lessonId={lessonId}
          resetKey={unitId}
          value={text}
          onChange={setText}
            onTranscribed={() => setUsedVoice(true)}
          onSubmit={submit}
          busy={save.isPending}
          rows={3}
          autoRecord={editing === 'voice'}
          placeholder="Cosa ricordi di questa unità?"
          ariaLabel="Racconto a memoria dell’unità"
          submitLabel="Confronta"
          submitSize="sm"
          submitShortcut="⌘Invio"
          textareaTestId="recall-after-input"
          submitTestId="recall-after-submit"
          extraRight={<Button variant="ghost" size="sm" onClick={() => setEditing(null)} className="text-muted-foreground">Annulla</Button>}
        />
      )}
      {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
    </section>
  )
}
