import { Info } from 'lucide-react'

import { Tooltip } from '@/components/ui/tooltip'

/** La lezione della domanda dietro una (i): i titoli lunghi non occupano la riga. */
export function QuestionLessonInfo({ title, details }: { title: string; details?: string }) {
  return (
    <Tooltip openOnClick content={<><span className="block font-semibold">{title}</span>{details && <span className="block">{details}</span>}</>}>
      {(trigger) => (
        <button type="button" aria-label={`Lezione: ${title}`} data-testid="question-lesson-info"
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          {...trigger}>
          <Info className="size-3.5" aria-hidden />
        </button>
      )}
    </Tooltip>
  )
}
