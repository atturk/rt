import { useMemo, useState } from 'react'
import { Mic } from 'lucide-react'

import { useRecallHistory } from '@/api/recall'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { MathText } from '@/components/MathText'
import { cn } from '@/lib/utils'
import { cleanComment, formatVastaGrade } from '@/lib/recall'

function formatShortDateTime(isoStr: string): string {
  try {
    const d = new Date(isoStr)
    if (isNaN(d.getTime())) return isoStr
    return `${d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })}, ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`
  } catch {
    return isoStr
  }
}

/** Registro di una domanda: tutti i tentativi dal più recente, con la valutazione che si apre. */
export function AnswerLog({ lessonId, questionId }: { lessonId: number; questionId: string }) {
  const { data, isPending, error, refetch } = useRecallHistory(lessonId)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const toggleExpand = (key: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const answers = useMemo(
    () => (data?.answers ?? [])
      .filter((answer) => answer.question_id === questionId && (answer.answer_text.trim() || (answer.rounds?.length ?? 0) > 0))
      .sort((x, y) => (y.answered_at > x.answered_at ? 1 : -1)),
    [data?.answers, questionId],
  )

  if (error && !data) return <ActionErrorAlert error={error} onDismiss={() => void refetch()} dismissLabel="Riprova" />
  if (isPending) return <div className="rt-skeleton h-10 rounded-md" role="status" aria-label="Carico le risposte" />
  if (!answers.length) return <p className="text-meta text-muted-foreground" data-testid="empty-answers">Nessuna risposta.</p>
  return (
    <div className="flex flex-col divide-y divide-border/60 rounded-md border px-3 py-1" data-testid="answer-log">
      {answers.map((ans, idx) => {
        const rowKey = ans.attempt_id || `${questionId}-${idx}-${ans.answered_at}`
        const isExpanded = expandedIds.has(rowKey)
        return (
          <div key={rowKey} className="flex flex-col py-2.5 first:pt-1 last:pb-1">
            <button
              type="button"
              onClick={() => toggleExpand(rowKey)}
              className="flex w-full items-start justify-between gap-3 text-left transition-opacity hover:opacity-80"
              data-testid="answer-row"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
                {ans.is_voice && <Mic className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                {ans.dont_know ? (
                  <span className="italic text-muted-foreground">Non lo so</span>
                ) : (
                  <span className="font-normal">
                    <MathText text={ans.answer_text} />
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                {typeof ans.grade === 'number' && (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold" data-testid="answer-grade">
                    {formatVastaGrade(ans.grade)}
                  </span>
                )}
                {(ans.rounds?.length ?? 0) > 0 && (
                  <span className="text-xs text-muted-foreground" data-testid="answer-rounds-count">
                    {ans.rounds!.length} {ans.rounds!.length === 1 ? 'giro' : 'giri'}
                  </span>
                )}
                <span
                  className={cn(
                    'text-xs font-medium',
                    ans.outcome === 'corretta'
                      ? 'text-success'
                      : ans.outcome === 'parziale'
                        ? 'text-warning'
                        : ans.outcome === 'sbagliata'
                          ? 'text-danger'
                          : 'text-foreground',
                  )}
                >
                  {ans.outcome === 'corretta'
                    ? 'Corretta'
                    : ans.outcome === 'parziale'
                      ? 'Parziale'
                      : ans.outcome === 'sbagliata'
                        ? 'Sbagliata'
                        : 'Risposta'}
                </span>
                <span className="text-meta text-muted-foreground">
                  {formatShortDateTime(ans.answered_at)}
                </span>
              </div>
            </button>

            {/* Valutazione espandibile */}
            {isExpanded && ans.evaluation && (
              <div
                className={cn(
                  'mt-2.5 rounded-lg border p-3 text-sm',
                  ans.outcome === 'corretta'
                    ? 'border-success/30 bg-success-soft'
                    : ans.outcome === 'parziale'
                      ? 'border-warning/30 bg-warning-soft'
                      : ans.outcome === 'sbagliata'
                        ? 'border-danger/30 bg-danger-soft'
                        : 'bg-muted/40',
                )}
                data-testid="answer-evaluation"
              >
                <p
                  className={cn(
                    'mb-1 text-xs font-semibold',
                    ans.outcome === 'corretta'
                      ? 'text-success'
                      : ans.outcome === 'parziale'
                        ? 'text-warning'
                        : ans.outcome === 'sbagliata'
                          ? 'text-danger'
                          : 'text-foreground',
                  )}
                >
                  {ans.outcome === 'corretta'
                    ? 'Giusto.'
                    : ans.outcome === 'parziale'
                      ? 'Risposta parziale.'
                      : ans.outcome === 'sbagliata'
                        ? 'Sbagliata.'
                        : 'Valutazione'}
                </p>
                {(ans.correttezza != null || ans.completezza != null || ans.attinenza != null) && (
                  <div className="mb-2 flex flex-wrap gap-2" data-testid="answer-eval-scores">
                    {ans.correttezza != null && (
                      <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                        Correttezza {ans.correttezza}%
                      </span>
                    )}
                    {ans.completezza != null && (
                      <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                        Completezza {ans.completezza}%
                      </span>
                    )}
                    {ans.attinenza != null && (
                      <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                        Attinenza {ans.attinenza}%
                      </span>
                    )}
                  </div>
                )}
                <div className="text-meta leading-relaxed">
                  <MathText
                    text={cleanComment(
                      ans.evaluation,
                      ans.correttezza != null || ans.completezza != null || ans.attinenza != null,
                    )}
                  />
                </div>
                {(ans.rounds?.length ?? 0) > 0 && (
                  <div className="mt-2.5 flex flex-col gap-1.5 border-t border-border/40 pt-2 text-xs" data-testid="answer-rounds-list">
                    {ans.rounds!.map((r, rIdx) => (
                      <div key={rIdx} className="rounded border border-border/50 bg-background/60 p-2">
                        <div className="flex items-center justify-between gap-2 text-muted-foreground">
                          <span className="font-semibold">Giro {rIdx + 1}</span>
                          {r.is_voice && <Mic className="size-3" aria-hidden />}
                        </div>
                        <p className="mt-0.5">
                          {r.dont_know ? <span className="italic text-muted-foreground">Non lo so</span> : <MathText text={r.answer_text} />}
                        </p>
                        {(r.errors?.length ?? 0) > 0 && (
                          <ul className="mt-1 list-inside list-disc text-warning">
                            {r.errors!.map((err, eIdx) => <li key={eIdx}>{err}</li>)}
                          </ul>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {ans.followup_question && (
                  <div className="mt-2.5 border-t border-border/40 pt-2 text-xs" data-testid="answer-followup-recap">
                    <p className="font-semibold text-muted-foreground">Approfondimento:</p>
                    <p className="mt-0.5"><MathText text={ans.followup_question} /></p>
                    {ans.followup_answer && (
                      <>
                        <p className="mt-1.5 font-semibold text-muted-foreground">Risposta:</p>
                        <p className="mt-0.5 italic"><MathText text={ans.followup_answer} /></p>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
