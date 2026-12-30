import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { jobFinished, useJobStatus } from '@/api/jobStatus'
import { BASE_RECALL_TYPES, useRecallTypes, recallKeys, useGenerateRecall, useStudyLesson, type RecallType } from '@/api/recall'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { JobProgress } from '@/components/JobProgress'
import { Button } from '@/components/ui/button'
import { QuestionTypeChips } from './QuestionTypeChips'
import { mostSuggested } from '@/lib/questionTypes'

/** La sessione usa le domande nuove appena il job le ha salvate. */
export function EmptyGeneration({ lessonId, unit, available = true, onGenerated }: {
  lessonId: number
  available?: boolean
  unit?: { id: string; suggestions?: boolean; suggestedQtype?: RecallType | null }
  onGenerated: () => void
}) {
  const study = useStudyLesson(unit?.suggestions !== undefined ? null : lessonId)
  const suggestions = unit?.suggestions ?? study.data?.suggestions ?? false
  const types = useRecallTypes(lessonId).data ?? BASE_RECALL_TYPES
  const generate = useGenerateRecall(lessonId)
  const client = useQueryClient()
  const suggested = suggestions ? unit?.suggestedQtype ?? mostSuggested(study.data?.units ?? [], types).type : null
  const [chosenType, setCustomType] = useState<RecallType | null>(null)
  const customType = chosenType ?? suggested ?? 'quiz'
  const [jobId, setJobId] = useState<string | null>(null)
  const job = useJobStatus(jobId)
  const running = !!jobId && !jobFinished(job.data)
  const start = (qtype: RecallType) => generate.mutate({
    qtype,
    ...(unit ? { unit_ids: [unit.id] } : {}),
  }, { onSuccess: accepted => setJobId(accepted.job_id) })
  if (!available && !jobId) return null
  return <div className="mt-4 text-left" data-testid="recall-empty-generation">
    {jobId && <JobProgress jobId={jobId} label="Genero le domande…" onFinished={state => {
      if (state !== 'succeeded') return
      void client.invalidateQueries({ queryKey: recallKeys.all(lessonId) }).then(() => {
        setJobId(null)
        onGenerated()
      })
    }} />}
    {!running && <div className="flex flex-wrap items-center justify-center gap-2 [&_button]:h-(--control-size) [&_[role=group]]:justify-center">
      <QuestionTypeChips lessonId={lessonId} types={types} value={customType} onChange={setCustomType} suggested={suggested} unit={!!unit} disabled={generate.isPending} groupLabel="Tipo di domanda da generare" />
      <Button disabled={generate.isPending || (!unit && types.some(t => t.id === customType && t.custom && !t.available))} onClick={() => start(customType)}>Genera</Button>
    </div>}
    {generate.isError && <ActionErrorAlert error={generate.error} onDismiss={generate.reset} className="mt-2" />}
  </div>
}
