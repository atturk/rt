import { typeLabel, questionTypeId } from '@/lib/recall'
import { Plus, Sparkles, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { errorMessage, type Schemas } from '@/api/client'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { useRecallTypes, BASE_RECALL_TYPES, useEditQuestion, useRecallQuestions, useRegenerateComment, type RecallQuestionDetail } from '@/api/recall'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { MissingModelAction } from '@/components/jobs/LessonConflictAction'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import { cn } from '@/lib/utils'

/** I tipi con il commento pregenerato dell'IA (per gli altri il modello non lo prevede). */
const TYPES_WITH_COMMENT = ['quiz', 'vasta']

const COMMENT_LABEL: Record<string, string> = {
  quiz: "Spiegazione della risposta giusta",
  vasta: 'Scaletta della risposta ideale',
}



/**
 * Modifica a mano di una domanda del pannello (4.2.2b3): il testo sempre, le alternative e la
 * risposta giusta nei quiz, il commento dell'IA dove il tipo lo prevede (anche riscritto dall'IA).
 * Salvata, la domanda torna fra quelle da porre.
 */
export function QuestionEditModal({ lessonId, question, open, onClose, onSaved }: {
  lessonId: number
  question: Pick<RecallQuestionDetail, 'id' | 'type' | 'custom_type'>
  open: boolean
  onClose: () => void
  onSaved?: () => void
}) {
  // Il testo delle domande da porre arriva senza soluzione: per modificarle serve reveal.
  const revealed = useRecallQuestions(lessonId, true)
  const full = revealed.data?.questions.find((q) => q.id === question.id)
  const types = useRecallTypes(lessonId).data ?? BASE_RECALL_TYPES
  return (
    <Modal open={open} onClose={onClose} title={`Modifica domanda · ${typeLabel(questionTypeId(question), types)}`}
      className="w-[min(560px,calc(100vw-32px))]" testId="question-edit-modal">
      {revealed.isError ? (
        <Alert tone="danger" className="mt-3">{errorMessage(revealed.error)}</Alert>
      ) : !full ? (
        <div className="mt-4 flex flex-col gap-2" aria-busy="true" role="status" aria-label="Carico la domanda">
          <div className="h-16 rounded bg-muted" />
          <div className="h-8 rounded bg-muted" />
        </div>
      ) : (
        <EditForm key={full.id} lessonId={lessonId} question={full} onClose={onClose} onSaved={onSaved} />
      )}
    </Modal>
  )
}

function EditForm({ lessonId, question, onClose, onSaved }: {
  lessonId: number
  question: RecallQuestionDetail
  onClose: () => void
  onSaved?: () => void
}) {
  const edit = useEditQuestion(lessonId)
  const regenerate = useRegenerateComment(lessonId)
  const [jobId, setJobId] = useState<string | null>(null)
  const job = useJobStatus(jobId)
  const isQuiz = question.type === 'quiz'
  const isVasta = question.type === 'vasta'
  const hasComment = TYPES_WITH_COMMENT.includes(question.type) || (question.type === 'personalizzata' && question.explanation != null)

  const [text, setText] = useState(question.question_text)
  const [options, setOptions] = useState<string[]>(() => {
    const given = question.options ?? []
    return [0, 1, 2, 3].map((i) => given[i] ?? '')
  })
  const [correct, setCorrect] = useState<number>(question.correct_index ?? 0)
  const [punti, setPunti] = useState<string[] | null>(() => (question.punti ? [...question.punti] : null))
  const [comment, setComment] = useState(question.explanation ?? '')

  // Il job restituisce la domanda col commento riscritto: si legge da lì, senza aspettare il refetch.
  const regenerated = jobFinished(job.data) ? (job.data?.result?.question as Schemas['RecallQuestion'] | undefined) : undefined
  const commentValue = regenerated?.explanation ?? comment
  const regenerating = jobId !== null && !jobFinished(job.data)

  const cleanedPunti = punti ? punti.map((p) => p.trim()) : null
  const puntiValid =
    !isVasta ||
    cleanedPunti === null ||
    (cleanedPunti.length >= 3 &&
      cleanedPunti.length <= 7 &&
      cleanedPunti.every((p) => p.length >= 2 && p.length <= 90) &&
      new Set(cleanedPunti.map((p) => p.toLowerCase())).size === cleanedPunti.length)

  const canSave = text.trim().length > 0
    && (!isQuiz || (options.every((o) => o.trim()) && new Set(options.map((o) => o.trim().toLowerCase())).size === 4))
    && puntiValid
    && (!hasComment || commentValue.trim().length > 0)

  const save = () => {
    edit.mutate({
      questionId: question.id,
      body: {
        question_text: text.trim(),
        options: isQuiz ? options.map((o) => o.trim()) : null,
        correct_index: isQuiz ? correct : null,
        explanation: hasComment ? commentValue.trim() : null,
        ...(isVasta && cleanedPunti !== null ? { punti: cleanedPunti } : {}),
      },
    }, { onSuccess: () => { onClose(); onSaved?.() } })
  }

  return (
    <div className="mt-3 flex flex-col gap-3">
      <div>
        <label htmlFor="edit-q-text" className="mb-1 block text-meta text-muted-foreground">Testo della domanda</label>
        <textarea
          id="edit-q-text"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="block w-full resize-y rounded-md border bg-card px-2.5 py-1.5 text-body focus-visible:outline-2 focus-visible:outline-ring"
        />
      </div>

      {isQuiz && (
        <fieldset>
          <legend className="mb-1 text-meta text-muted-foreground">Alternative (la giusta è quella segnata)</legend>
          <div className="flex flex-col gap-1.5">
            {options.map((option, i) => (
              <label key={i} className={cn('flex items-center gap-2 rounded-md border px-2 py-1.5', correct === i && 'border-success bg-success-soft')}>
                <input
                  type="radio"
                  name="edit-q-correct"
                  checked={correct === i}
                  onChange={() => setCorrect(i)}
                  aria-label={`La ${i + 1}ª alternativa è quella giusta`}
                  className="size-4 shrink-0 text-primary focus-visible:outline-2 focus-visible:outline-ring"
                />
                <span className="shrink-0 text-meta font-semibold text-muted-foreground">{'ABCD'[i]}.</span>
                <Input
                  value={option}
                  aria-label={`Alternativa ${'ABCD'[i]}`}
                  onChange={(e) => setOptions(options.map((o, j) => (j === i ? e.target.value : o)))}
                  className="h-8 flex-1 border-0 bg-transparent px-1 py-0 focus-visible:outline-0"
                />
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {isVasta && punti !== null && (
        <fieldset>
          <div className="mb-1 flex items-center justify-between gap-2">
            <legend className="text-meta text-muted-foreground">Punti da toccare (3-7)</legend>
            {punti.length < 7 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPunti([...punti, ''])}
                data-testid="question-edit-add-point"
              >
                <Plus className="mr-1 size-3.5" aria-hidden />
                Aggiungi punto
              </Button>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            {punti.map((pt, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <span className="w-5 shrink-0 text-right text-meta text-muted-foreground">{i + 1}.</span>
                <Input
                  value={pt}
                  aria-label={`Punto ${i + 1}`}
                  maxLength={90}
                  onChange={(e) => setPunti(punti.map((p, j) => (j === i ? e.target.value : p)))}
                  className="h-8 flex-1"
                />
                {punti.length > 3 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Rimuovi punto ${i + 1}`}
                    onClick={() => setPunti(punti.filter((_, j) => j !== i))}
                    className="px-2 text-muted-foreground hover:text-danger"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {isVasta && punti === null && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setPunti(['', '', ''])}
            data-testid="question-edit-init-points"
          >
            <Plus className="mr-1.5 size-3.5" aria-hidden />
            Aggiungi punti da toccare
          </Button>
        </div>
      )}

      {hasComment && (
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="edit-q-comment" className="text-meta text-muted-foreground">{COMMENT_LABEL[question.type] ?? "Soluzione attesa"}</label>
            <Button
              variant="ghost"
              size="sm"
              disabled={regenerating || regenerate.isPending}
              data-testid="question-edit-regenerate"
              onClick={() => regenerate.mutate(question.id, { onSuccess: (accepted) => setJobId(accepted.job_id) })}
            >
              <Sparkles className="mr-1.5 size-3.5" aria-hidden />
              {regenerating ? 'Riscrivo…' : "Rigenera con l'IA"}
            </Button>
          </div>
          <textarea
            id="edit-q-comment"
            rows={4}
            value={commentValue}
            disabled={regenerating}
            onChange={(e) => setComment(e.target.value)}
            className="block w-full resize-y rounded-md border bg-card px-2.5 py-1.5 text-meta focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
      )}

      {job.data?.state === 'failed' && (
        <Alert tone="danger" className="flex flex-col gap-2">
          <p>{job.data.error_message || job.data.error || 'Rigenerazione non riuscita.'}</p>
          <MissingModelAction job={job.data} />
        </Alert>
      )}
      {regenerate.isError && <ActionErrorAlert error={regenerate.error} onDismiss={regenerate.reset} />}
      {edit.isError && <ActionErrorAlert error={edit.error} onDismiss={edit.reset} />}

      <p className="text-meta text-muted-foreground">La domanda modificata torna fra quelle da porre.</p>
      <div className="flex items-center justify-end gap-2 border-t pt-3">
        <Button variant="outline" size="sm" onClick={onClose}>Annulla</Button>
        <Button size="sm" disabled={!canSave || edit.isPending || regenerating} onClick={save} data-testid="question-edit-save">Salva</Button>
      </div>
    </div>
  )
}
