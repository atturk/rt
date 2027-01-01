import { CircleCheck, CircleDashed, History, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { MathText } from '@/components/MathText'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { LinkMenuButton } from '@/components/ui/menu'
import { UnknownFilters } from '@/components/shell/SearchHelp'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonTitle } from '@/lib/format'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { matchKey, type QuestionResult } from '@/lib/questionPool'
import { cn } from '@/lib/utils'
import { AnswerLog } from './AnswerLog'
import { QuestionLessonInfo } from './QuestionLessonInfo'

export function QuestionsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Caricamento delle domande" className="divide-y rounded-lg border bg-card">
      {[70, 55, 80, 65].map(width => (
        <div key={width} className="space-y-2.5 px-4 py-4" aria-hidden>
          <div className="rt-skeleton h-3 w-1/4 rounded" />
          <div className="rt-skeleton h-4 rounded" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  )
}

const RESULTS_STEP = 100

const lessonDetails = (lesson: QuestionResult['lesson']) => [subjectName(lesson.materia), shortDate(lesson.data)].filter(Boolean).join(' · ')

export function QuestionResults({ results, typeName, selecting, selected, onToggle, onEdit, onStatus, onDelete, busy, unknownFilters = [] }: {
  results: QuestionResult[]
  typeName: (type: string) => string
  selecting: boolean
  selected: ReadonlySet<string>
  onToggle: (key: string) => void
  onEdit: (question: QuestionResult) => void
  onStatus: (question: QuestionResult, status: 'pending' | 'asked') => void
  onDelete: (question: QuestionResult) => void
  busy: boolean
  /** Filtri scritti nelle ricerche che non esistono, da dire se non si trova niente. */
  unknownFilters?: readonly string[]
}) {
  const [limit, setLimit] = useState(RESULTS_STEP)
  const [logOpen, setLogOpen] = useState<string | null>(null)
  if (!results.length) return (
    <div role="status" className="grid gap-1">
      <p className="text-body text-muted-foreground">Nessuna domanda corrisponde ai filtri.</p>
      <UnknownFilters names={unknownFilters} />
    </div>
  )
  return (
    <ul aria-label="Domande filtrate" className="divide-y rounded-lg border bg-card" data-testid="question-results">
      {results.slice(0, limit).map(question => {
        const key = matchKey(question)
        const checked = selected.has(key)
        const showLog = logOpen === key
        return (
          <li key={key} data-question={key} className={cn('px-2 py-3', selecting && checked && 'bg-muted/60')}>
            <div className="flex items-start gap-1.5">
              {/* Il posto della casella c'è sempre: accendendo la selezione il testo non si sposta. */}
              <span className="flex size-7 shrink-0 items-center justify-center">
                {selecting && <Checkbox label={`Seleziona: ${question.question_text}`} checked={checked} onChange={() => onToggle(key)} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-h-7 flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
                  <span>{typeName(question.type)} · unità {question.unit_ids.join(', ')}</span>
                  <QuestionLessonInfo title={lessonTitle(question.lesson)} details={lessonDetails(question.lesson)} />
                  <span className="ml-auto flex flex-wrap gap-1.5">
                    {question.due && <Badge tone="warning">In scadenza</Badge>}
                    {question.outcome === 'corretta' && <Badge tone="success">Corretta</Badge>}
                    {question.outcome === 'sbagliata' && <Badge tone="danger">Sbagliata</Badge>}
                    {!question.seen && <Badge>Da porre</Badge>}
                  </span>
                </div>
                <p className="wrap-anywhere text-body font-medium"><MathText text={question.question_text} /></p>
              </div>
              <span className="flex shrink-0 justify-end md:w-11">
                {question.answers > 0 && (
                  <Tooltip content="Risposte date">
                    {(trigger) => (
                      <button type="button" {...trigger} aria-label={`Risposte date: ${question.answers}`} aria-expanded={showLog}
                        onClick={() => setLogOpen(showLog ? null : key)}
                        className={cn('inline-flex h-7 min-w-9 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-meta tabular-nums hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
                          showLog && 'bg-accent text-accent-foreground')}>
                        <History className="size-4" aria-hidden />{question.answers}
                      </button>
                    )}
                  </Tooltip>
                )}
              </span>
              <LinkMenuButton label="Azioni sulla domanda" icon={MoreHorizontal} className="shrink-0" buttonClassName="size-7 min-w-7"
                unavailable={busy ? 'salvataggio in corso' : null}
                items={[
                  { label: 'Modifica', icon: Pencil, onSelect: () => onEdit(question) },
                  {
                    label: question.seen ? 'Segna da porre' : 'Segna come posta',
                    icon: question.seen ? CircleDashed : CircleCheck,
                    onSelect: () => onStatus(question, question.seen ? 'pending' : 'asked'),
                  },
                  { label: 'Elimina', icon: Trash2, className: 'text-danger', onSelect: () => onDelete(question) },
                ]} />
            </div>
            {showLog && <div className="ml-8 mr-1 mt-2"><AnswerLog lessonId={question.lesson.id} questionId={question.question_id} /></div>}
          </li>
        )
      })}
      {results.length > limit && (
        <li className="flex justify-center px-4 py-3">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + RESULTS_STEP)}>Mostra altre {Math.min(RESULTS_STEP, results.length - limit)}</Button>
        </li>
      )}
    </ul>
  )
}
