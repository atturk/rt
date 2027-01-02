import { Check, CircleAlert, FileWarning, LoaderCircle, Play } from 'lucide-react'
import { Link } from 'react-router'

import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { buttonVariants } from '@/components/ui/button-variants'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip } from '@/components/ui/tooltip'
import { lessonTitle, type Lesson } from '@/lib/format'
import { shortDate, subjectName } from '@/lib/lessonsPage'
import { cn } from '@/lib/utils'

import { COST_HINT, actionLabel, hasFinal, needsDecision, onlyBuild, type Preparation } from './prepareLessons'

/** Al posto del foglio quando la lezione non ha ancora il documento finale. */
export function LessonNotReady({ lesson, preparation }: { lesson: Lesson; preparation: Preparation }) {
  const job = preparation.jobOf(lesson.id)
  const failure = job ? null : preparation.failureOf(lesson.id)
  const stale = lesson.phases.build === 'STALE'
  const waiting = needsDecision(job)
  return (
    <div className="m-auto flex max-w-md flex-col items-center gap-4 p-6 text-center" data-testid="export-not-ready">
      {waiting ? <CircleAlert className="size-8 text-warning" aria-hidden /> : job ? <LoaderCircle className="size-8 animate-spin text-muted-foreground" aria-hidden /> : <FileWarning className="size-8 text-muted-foreground" aria-hidden />}
      <p role="status" className="text-body font-medium">
        {waiting ? 'Serve la tua approvazione' : job ? 'Lavorazione in corso' : stale ? 'Il documento finale non è aggiornato' : 'Manca il documento finale'}
      </p>
      {(preparation.error || failure) && <Alert tone="danger">{preparation.error || failure}</Alert>}
      <div className="flex flex-wrap items-center justify-center gap-2">
        {!job && <Button title={onlyBuild(lesson) ? undefined : COST_HINT} disabled={preparation.starting} onClick={() => preparation.prepare([lesson])}>
          <Play aria-hidden />{actionLabel(lesson)}
        </Button>}
        <Link to={`/lezioni/${lesson.id}`} className={buttonVariants({ variant: waiting ? 'default' : 'outline' })}>Apri la lezione</Link>
      </div>
    </div>
  )
}

/** Lezioni da esportare: già salvate, pronte o da preparare. Con onSelect se ne apre una. */
export function ExportLessonList({ lessons, needsFinal, saved, current, preparation, onSelect }: {
  lessons: Lesson[]; needsFinal: boolean; saved: ReadonlySet<number>; current?: number; preparation: Preparation; onSelect?: (index: number) => void
}) {
  const missing = needsFinal ? lessons.filter((lesson) => !hasFinal(lesson) && !preparation.jobOf(lesson.id)) : []
  return (
    <div className="flex flex-col">
      <ul className="flex flex-col" data-testid="export-lessons">
        {lessons.map((lesson, index) => {
          const title = lessonTitle(lesson)
          const missingFinal = needsFinal && !hasFinal(lesson)
          const text = <>
            <span className="block truncate text-body">{title}</span>
            <span className="block truncate text-meta text-muted-foreground">{[lesson.materia && subjectName(lesson.materia), lesson.data && shortDate(lesson.data)].filter(Boolean).join(' · ')}</span>
          </>
          return (
            <li key={lesson.id} className={cn('flex items-center gap-1 rounded-md pr-1', current === lesson.id && 'bg-accent text-accent-foreground')}>
              {onSelect
                ? <button type="button" aria-current={current === lesson.id || undefined} onClick={() => onSelect(index)} className="min-w-0 flex-1 cursor-pointer rounded-md px-3 py-1.5 text-left hover:bg-muted/60">{text}</button>
                : <div className="min-w-0 flex-1 px-3 py-1.5">{text}</div>}
              {saved.has(lesson.id) ? <Tooltip content="Salvata">{(trigger) => <span {...trigger} className="grid size-(--control-size) shrink-0 place-items-center text-success"><Check className="size-4" aria-label="Salvata" /></span>}</Tooltip>
                : missingFinal && needsDecision(preparation.jobOf(lesson.id)) ? <Tooltip content="Serve la tua approvazione">{(trigger) => <span {...trigger} className="grid size-(--control-size) shrink-0 place-items-center text-warning"><CircleAlert className="size-4" aria-label="Serve la tua approvazione" /></span>}</Tooltip>
                : missingFinal && preparation.jobOf(lesson.id) ? <span className="grid size-(--control-size) shrink-0 place-items-center"><LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Lavorazione in corso" /></span>
                  : missingFinal ? <IconButton label={actionLabel(lesson)} hint={onlyBuild(lesson) ? undefined : COST_HINT} icon={FileWarning} disabled={preparation.starting} onClick={() => preparation.prepare([lesson])} /> : null}
            </li>
          )
        })}
      </ul>
      {missing.length > 1 && <Button variant="outline" size="sm" className="mx-3 mt-2" title={missing.every(onlyBuild) ? undefined : COST_HINT} disabled={preparation.starting} onClick={() => preparation.prepare(missing)}>
        <Play aria-hidden />Prepara le {missing.length} senza documento finale
      </Button>}
    </div>
  )
}
