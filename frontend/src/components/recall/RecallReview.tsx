import { lazy, Suspense } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { useIssues, useLesson } from '@/api/hooks'
import { useRecallHistory, useStudyLesson, type RecallAnswerRecord, type RecallQuestion } from '@/api/recall'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { MathText } from '@/components/MathText'
import { PageHeader } from '@/components/shell/PageHeader'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { lessonTitle } from '@/lib/format'
import { cleanComment, formatVastaGrade } from '@/lib/recall'
import { cn } from '@/lib/utils'

const ReviewReading = lazy(() => import('@/components/study/Study').then(module => ({ default: module.ReviewReading })))

const READ_PARAM = 'rileggi'

function focusReview(node: HTMLDivElement | null) {
  node?.focus()
}

export default function RecallReview({
  lessonIds, unitId, questionIds, onBack, onFinish, onAdvance, advanceLabel, closing, error, onDismissError,
}: {
  lessonIds: number[]
  unitId?: string
  questionIds: ReadonlyMap<number, ReadonlySet<string>>
  onBack: () => void
  onFinish: () => Promise<void>
  onAdvance?: () => void
  advanceLabel?: string
  closing: boolean
  error: unknown
  onDismissError: () => void
}) {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [, readingLesson, readingUnit] = params.get(READ_PARAM)?.match(/^(\d+):(.+)$/) ?? []
  if (readingUnit && lessonIds.includes(Number(readingLesson))) {
    return (
      <Suspense fallback={<p role="status" className="p-4 text-body text-muted-foreground">Carico il paragrafo…</p>}>
        <ReviewReading lessonId={Number(readingLesson)} unitId={readingUnit} onBack={() => navigate(-1)} />
      </Suspense>
    )
  }

  return (
    <div ref={focusReview} tabIndex={-1} className="flex min-h-dvh flex-col outline-none">
      <PageHeader title="Punti da rivedere" back={{ onClick: onBack, label: 'Torna al ripasso' }} />
      <div className="mx-auto flex w-full max-w-(--reading-width) flex-col gap-5 px-4 py-6">
        {lessonIds.map(id => (
          <ReviewLesson key={id} id={id} onlyUnit={unitId} questionIds={questionIds.get(id)} showTitle={lessonIds.length > 1} />
        ))}
        <ActionErrorAlert error={error} onDismiss={onDismissError} />
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4 [&_button]:min-h-(--control-size)">
          <Button variant="outline" onClick={onBack} disabled={closing}>Torna al ripasso</Button>
          <Button variant={onAdvance ? 'outline' : 'default'} onClick={() => void onFinish()} disabled={closing}>Chiudi ripasso</Button>
          {onAdvance && <Button onClick={onAdvance} disabled={closing}>{advanceLabel ?? 'Avanti'}</Button>}
        </div>
      </div>
    </div>
  )
}

type ReviewAnswer = { question: RecallQuestion; answer: RecallAnswerRecord }

function ReviewLesson({ id, onlyUnit, questionIds, showTitle }: {
  id: number
  onlyUnit?: string
  questionIds?: ReadonlySet<string>
  showTitle: boolean
}) {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const lesson = useLesson(id)
  const study = useStudyLesson(id, 'always')
  const issues = useIssues(id)
  const needsHistory = Boolean(questionIds?.size)
  const history = useRecallHistory(id, needsHistory)
  const failed = study.isError || issues.isError || (needsHistory && history.isError)
  const loading = study.isPending || issues.isPending || (needsHistory && history.isPending)

  const latest = new Map<string, RecallAnswerRecord>()
  for (const answer of history.data?.answers ?? []) {
    if (!questionIds?.has(answer.question_id) || !answer.answer_text.trim() || latest.has(answer.question_id)) continue
    // I giri intermedi di una vasta restano nello storico senza un esito finale.
    if (answer.outcome == null && answer.grade == null) continue
    latest.set(answer.question_id, answer)
  }
  const weakAnswers = new Map<string, ReviewAnswer[]>()
  for (const question of history.data?.questions ?? []) {
    const answer = latest.get(question.id)
    if (!answer || (answer.outcome !== 'sbagliata' && answer.outcome !== 'parziale' && !(answer.grade != null && answer.grade < 18))) continue
    for (const unitId of question.unit_ids.length ? question.unit_ids : ['']) {
      const entries = weakAnswers.get(unitId) ?? []
      entries.push({ question, answer })
      weakAnswers.set(unitId, entries)
    }
  }

  const openIssues = (issues.data?.items ?? []).filter(item => !item.decision || item.needs_reconfirmation)
  const units = new Map(study.data?.units.map(unit => [unit.id, unit]))
  // Mantieni l'ordine del testo e includi anche i punti rimasti senza paragrafo.
  const unitIds = new Set([...units.keys(), ...weakAnswers.keys(), ...openIssues.map(item => String(item.issue.unit_id ?? ''))])
  const groups = [...unitIds].filter(key => !onlyUnit || key === onlyUnit).map(key => ({
    key,
    unit: units.get(key),
    answers: weakAnswers.get(key) ?? [],
    doubts: openIssues.filter(item => (item.issue.unit_id ?? '') === key),
  })).filter(group => group.answers.length > 0 || group.doubts.length > 0)

  return (
    <section className="flex flex-col gap-3">
      {showTitle && <h2 className="wrap-anywhere text-body font-semibold">{lesson.data ? lessonTitle(lesson.data) : 'Lezione'}</h2>}
      {failed && (
        <Alert tone="danger" className="flex flex-wrap items-center justify-between gap-2">
          Impossibile caricare tutti i punti da rivedere.
          <Button variant="outline" size="sm" className="min-h-(--control-size)" onClick={() => {
            if (study.isError) void study.refetch()
            if (issues.isError) void issues.refetch()
            if (needsHistory && history.isError) void history.refetch()
          }}>Riprova</Button>
        </Alert>
      )}
      {!failed && loading && <p role="status" className="text-meta text-muted-foreground">Carico i punti da rivedere…</p>}
      {!failed && !loading && groups.length === 0 && <p className="text-body text-muted-foreground">Nessun punto da rivedere.</p>}
      {!study.isPending && groups.map(({ key, unit, answers, doubts }) => {
        const Heading = showTitle ? 'h3' : 'h2'
        return (
          <article key={key} className="space-y-4 rounded-lg border bg-card p-4">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <Heading className="min-w-0 wrap-anywhere text-body font-semibold">
                {unit ? `${unit.id} ${unit.title}` : key ? `Unità ${key} non disponibile` : 'Senza unità'}
              </Heading>
              {unit && <Link
                to={`/studio/lezione/${id}?unita=${encodeURIComponent(unit.id)}`}
                aria-label={`Rileggi il paragrafo ${unit.id} ${unit.title}`}
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'min-h-(--control-size)')}
                onClick={event => {
                  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  const search = new URLSearchParams(params)
                  search.set(READ_PARAM, `${id}:${unit.id}`)
                  setParams(search, { state })
                }}
              >
                Rileggi il paragrafo
              </Link>}
            </header>
            {answers.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <p className="text-meta font-semibold">Risposte da rivedere</p>
                <ul className="space-y-3">
                  {answers.map(entry => <AnswerItem key={entry.question.id} {...entry} />)}
                </ul>
              </div>
            )}
            {doubts.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <p className="text-meta font-semibold">Dubbi sul testo</p>
                <ul className="space-y-2">
                  {doubts.map(({ issue }) => (
                    <li key={String(issue.id)} className="wrap-anywhere text-meta">
                      <MathText text={String(issue.reason || issue.claim || 'Punto da verificare')} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </article>
        )
      })}
    </section>
  )
}

function AnswerItem({ question, answer }: ReviewAnswer) {
  const wrong = answer.outcome === 'sbagliata' || (answer.grade != null && answer.grade < 18)
  const comment = cleanComment(answer.followup_evaluation ?? answer.parte_mancante ?? answer.evaluation ?? question.explanation ?? undefined)
  const scores = [
    ['Correttezza', answer.followup_correttezza ?? answer.correttezza],
    ['Completezza', answer.followup_completezza ?? answer.completezza],
    ['Attinenza', answer.followup_attinenza ?? answer.attinenza],
  ] as const
  return (
    <li className="space-y-1 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={wrong ? 'danger' : 'warning'}>{wrong ? 'Sbagliata' : 'Parziale'}</Badge>
        {answer.grade != null && <Badge>{formatVastaGrade(answer.grade)}</Badge>}
        {answer.is_voice && <Badge>Risposta a voce</Badge>}
      </div>
      <p className="text-body"><MathText text={question.question_text} /></p>
      <div className="flex flex-wrap gap-x-3 text-meta text-muted-foreground empty:hidden">
        {scores.map(([label, value]) => value != null && <span key={label}>{label} {value}%</span>)}
      </div>
      {comment && <p className="text-meta text-muted-foreground"><MathText text={comment} /></p>}
    </li>
  )
}
