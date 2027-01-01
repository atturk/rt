import { ChevronDown, Info, Mic } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import type { RecallRoundRecord } from '@/api/recall'
import { MathText } from '@/components/MathText'
import { formatVastaGrade } from '@/lib/recall'
import { cn } from '@/lib/utils'
import { AnswerComposer } from './AnswerComposer'
import { PointsStepper, type PointStatus } from './PointsStepper'

export interface VastaFinalState {
  grade: number
  outcome?: 'corretta' | 'parziale' | 'sbagliata'
  commento: string
  correttezza?: number | null
  completezza?: number | null
  attinenza?: number | null
}

function StudentBubble({ round }: { round: RecallRoundRecord }) {
  return (
    <div
      className="ml-auto max-w-[85%] rounded-lg border bg-card px-3.5 py-2.5 text-body text-justify hyphens-auto"
      data-testid="vasta-student-bubble"
    >
      <div className="flex items-start gap-2">
        {round.is_voice && <Mic className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <div className="min-w-0 flex-1">
          {round.dont_know ? (
            <span className="italic text-muted-foreground">Non lo so</span>
          ) : (
            <MathText text={round.answer_text} />
          )}
        </div>
      </div>
    </div>
  )
}

export function VastaIntermediateThread({
  points,
  rounds,
  covered,
  busy,
  evaluating,
  writtenAnswer,
  onWrittenAnswerChange,
  onSubmitWritten,
  onDontKnow,
  onRecording,
  submitShortcut,
  lessonId,
  resetKey,
}: {
  points: string[]
  rounds: RecallRoundRecord[]
  covered: number[]
  busy: boolean
  evaluating: boolean
  writtenAnswer: string
  onWrittenAnswerChange: (value: string) => void
  onSubmitWritten: () => void
  onDontKnow: () => void
  onRecording?: (active: boolean) => void
  submitShortcut: string
  lessonId: number
  resetKey: string
}) {
  const coveredSet = new Set(covered)
  const missingCount = Math.max(0, points.length - coveredSet.size)
  const cumulativeByRound: number[] = []
  const running = new Set<number>()
  for (const r of rounds) {
    for (const idx of r.covered ?? []) running.add(idx)
    cumulativeByRound.push(running.size)
  }

  return (
    <div className="flex flex-col gap-3" data-testid="vasta-intermediate-thread">
      {rounds.map((r, idx) => {
        const isLatest = idx === rounds.length - 1
        if (!isLatest) {
          const coveredAtRound = cumulativeByRound[idx] ?? 0
          return (
            <div key={idx} className="flex flex-col gap-2">
              <StudentBubble round={r} />
              <div
                className="flex items-center justify-between rounded-md border border-warning/30 bg-warning-soft/50 px-3 py-1.5 text-meta text-muted-foreground"
                data-testid="vasta-round-collapsed"
              >
                <span>Giro {idx + 1}</span>
                <span className="tabular-nums">{coveredAtRound} di {points.length} punti</span>
              </div>
            </div>
          )
        }

        const statuses: PointStatus[] = points.map((_, ptIdx) => (coveredSet.has(ptIdx) ? 'covered' : 'missing'))
        return (
          <div key={idx} className="flex flex-col gap-3">
            <StudentBubble round={r} />
            <div
              className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning-soft p-3.5 text-body"
              data-testid="vasta-intermediate-card"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-warning">
                  {missingCount === 1 ? 'Manca 1 punto' : `Mancano ${missingCount} punti`}
                </p>
                <span className="text-meta text-muted-foreground tabular-nums">
                  {coveredSet.size} di {points.length}
                </span>
              </div>

              <PointsStepper points={points} statuses={statuses} />

              {(r.errors?.length ?? 0) > 0 && (
                <ul className="flex flex-col gap-1.5 border-t border-warning/25 pt-2.5" data-testid="vasta-round-errors">
                  {r.errors!.map((err, eIdx) => (
                    <li key={eIdx} className="flex items-start gap-2 text-meta text-foreground">
                      <Info className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                      <span className="min-w-0 flex-1 leading-snug">
                        <MathText text={err} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {!evaluating && (
                <div className="border-t border-warning/25 pt-3">
                  <AnswerComposer
                    value={writtenAnswer}
                    onChange={onWrittenAnswerChange}
                    onSubmit={onSubmitWritten}
                    onDontKnow={onDontKnow}
                    onRecording={onRecording}
                    busy={busy}
                    placeholder="Completa la tua risposta…"
                    ariaLabel="Completa la tua risposta"
                    rows={3}
                    submitShortcut={submitShortcut}
                    lessonId={lessonId}
                    resetKey={resetKey}
                  />
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function VastaFinalCard({
  points,
  rounds,
  covered,
  finalState,
  unitIds,
  activeLessonId,
}: {
  points: string[]
  rounds: RecallRoundRecord[]
  covered: number[]
  finalState: VastaFinalState
  unitIds: string[]
  activeLessonId: number
}) {
  const [answersOpen, setAnswersOpen] = useState(false)
  const coveredSet = new Set(covered)
  const grade = finalState.grade
  const tone = grade >= 27 ? 'success' : grade >= 18 ? 'warning' : 'danger'
  const statuses: PointStatus[] = points.map((_, idx) => (coveredSet.has(idx) ? 'covered' : 'unknown'))

  return (
    <div className="flex flex-col gap-3">
      {rounds.length > 0 && (
        <div className="rounded-lg border bg-card">
          <button
            type="button"
            onClick={() => setAnswersOpen((v) => !v)}
            aria-expanded={answersOpen}
            data-testid="vasta-answers-toggle"
            className="flex w-full items-center justify-between gap-2 rounded-lg px-3.5 py-2 text-left text-meta text-muted-foreground transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>Le tue risposte · {rounds.length}</span>
            <ChevronDown
              className={cn('size-4 shrink-0 transition-transform', answersOpen && 'rotate-180')}
              aria-hidden
            />
          </button>
          {answersOpen && (
            <div className="flex flex-col gap-2 border-t px-3.5 py-3" data-testid="vasta-answers-list">
              {rounds.map((r, idx) => (
                <StudentBubble key={idx} round={r} />
              ))}
            </div>
          )}
        </div>
      )}

      <div
        className={cn(
          'flex flex-col gap-3 rounded-lg border p-4 text-body',
          tone === 'success' && 'border-success/40 bg-success-soft',
          tone === 'warning' && 'border-warning/40 bg-warning-soft',
          tone === 'danger' && 'border-danger/30 bg-danger-soft',
        )}
        data-testid="recall-result-card"
      >
        <p
          className={cn(
            'text-2xl font-bold tracking-tight',
            tone === 'success' && 'text-success',
            tone === 'warning' && 'text-warning',
            tone === 'danger' && 'text-danger',
          )}
          data-testid="vasta-final-grade"
        >
          {formatVastaGrade(grade)}
        </p>

        {(finalState.correttezza != null || finalState.completezza != null || finalState.attinenza != null) && (
          <div className="flex flex-wrap gap-2" data-testid="recall-eval-scores">
            {finalState.correttezza != null && (
              <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                Correttezza {finalState.correttezza}%
              </span>
            )}
            {finalState.completezza != null && (
              <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                Completezza {finalState.completezza}%
              </span>
            )}
            {finalState.attinenza != null && (
              <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
                Attinenza {finalState.attinenza}%
              </span>
            )}
          </div>
        )}

        <PointsStepper variant="compact" points={points} statuses={statuses} />

        {finalState.commento && (
          <p className="text-meta leading-relaxed text-foreground">
            <MathText text={finalState.commento} />
          </p>
        )}

        {unitIds.length > 0 && activeLessonId > 0 && (
          <p className="text-meta">
            <Link
              to={`/studio/lezione/${activeLessonId}?unita=${encodeURIComponent(unitIds[0])}`}
              className="font-medium text-link underline underline-offset-2 hover:opacity-80"
            >
              {unitIds.length === 1 ? `Rileggi l'unità ${unitIds[0]}` : `Rileggi le unità ${unitIds.join(', ')}`}
            </Link>
          </p>
        )}
      </div>
    </div>
  )
}
