import { Link, useParams, useSearchParams } from 'react-router'
import { useDailyReview, usePostponeDailyReview } from '@/api/dailyReview'
import { useSubjects } from '@/api/subjects'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { MathText } from '@/components/MathText'
import { PageBody, PageHeader } from '@/components/shell/PageHeader'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { Select } from '@/components/ui/select'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { DAILY_REVIEW_PREFERENCE, usePreference } from '@/lib/preferences'
import { LightweightSession } from './LightweightSession'

function DisabledReview() {
  return (
    <p className="text-body">
      Il ripasso giornaliero è disattivato.{' '}
      <Link to="/impostazioni/domande" className="text-link underline">Apri Impostazioni › Domande</Link>
    </p>
  )
}

function DailyQueue() {
  const [params, setParams] = useSearchParams()
  const materia = params.get('materia') ?? ''
  const subjects = useSubjects()
  const query = useDailyReview(materia)
  const postpone = usePostponeDailyReview()
  const names = new Set([...(materia ? [materia] : []), ...(subjects.data ?? []).map(subject => subject.nome)])
  const search = materia ? `?materia=${encodeURIComponent(materia)}` : ''

  if (query.data?.enabled === false) return <DisabledReview />
  return (
    <>
      {names.size > 0 && (
        <div className="mb-4 flex max-w-sm items-center gap-3">
          <label htmlFor="daily-review-subject" className="text-body">Materia</label>
          <Select
            id="daily-review-subject"
            className="h-(--control-size)"
            value={materia}
            onChange={(event) => setParams(event.target.value ? { materia: event.target.value } : {}, { replace: true })}
          >
            <option value="">Tutte le materie</option>
            {[...names].map(name => <option key={name} value={name}>{subjectName(name)}</option>)}
          </Select>
        </div>
      )}
      <ActionErrorAlert error={query.error} onDismiss={() => void query.refetch()} dismissLabel="Riprova" />
      <ActionErrorAlert error={postpone.error} onDismiss={postpone.reset} />
      {query.isPending && <p role="status" className="text-body text-muted-foreground">Carico il ripasso…</p>}
      {query.data?.items.length === 0 && <p className="text-body text-muted-foreground">Nessuna domanda in scadenza oggi.</p>}
      {query.data && query.data.items.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {query.data.items.map((item) => (
            <li key={`${item.lesson_id}:${item.question_id}`}
              className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                <p className="text-meta text-muted-foreground">
                  {[subjectName(item.materia), item.lesson_title].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-1 break-words text-body"><MathText text={item.question_text} /></p>
                <p className="mt-1 text-meta text-muted-foreground">
                  Risposta {item.outcome} il {shortDate(item.answered_on)} · Ripassa dopo {item.interval_days}{' '}
                  {item.interval_days === 1 ? 'giorno' : 'giorni'} · {item.postponed ? 'Rinviata al' : 'Scadenza'}{' '}
                  {shortDate(item.due_on)}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Link
                  to={`/recall/oggi/${item.lesson_id}/${encodeURIComponent(item.question_id)}${search}`}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Ripassa
                </Link>
                <Button variant="ghost" size="sm" disabled={postpone.isPending}
                  onClick={() => postpone.mutate({ lessonId: item.lesson_id, questionId: item.question_id })}>
                  Rimanda a domani
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

export function DailyReviewPage() {
  const [enabled] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  return (
    <>
      <PageHeader title="Ripasso di oggi" back={{ to: '/', label: 'Torna alle lezioni' }} />
      <PageBody className="max-w-4xl">{enabled === false ? <DisabledReview /> : <DailyQueue />}</PageBody>
    </>
  )
}

export function DailyReviewSession() {
  const { questionId } = useParams()
  const [enabled] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  if (enabled === false) return <DailyReviewPage />
  return <LightweightSession key={questionId} dailyQuestionId={questionId} />
}
