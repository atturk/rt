import { ChevronLeft, ChevronRight } from 'lucide-react'
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { MathText } from '@/components/MathText'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Modal } from '@/components/ui/modal'
import { useIsNarrow } from '@/lib/phone'
import { cn } from '@/lib/utils'
import { issueLabels, issueOf, type IssueItem } from '../reviewIssues'

const ReviewSourcePage = lazy(() => import('./ReviewSourcePage'))
const loadingSource = <p role="status" className="text-meta text-muted-foreground">Carico la fonte…</p>
const paneClass = 'row-start-1 min-w-0 overflow-y-auto rounded-lg border bg-background p-3 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

type ComparisonProps = {
  lessonId: number
  items: IssueItem[]
  selected: IssueItem | undefined
  onSelect: (id: string) => void
  excerpt: ReactNode
}

export function ReviewComparison({ open, onClose, ...comparison }: ComparisonProps & { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} title="Confronta testo e fonte" onClose={onClose}
      className="max-h-[calc(100dvh-24px)] w-[min(72rem,calc(100vw-24px))]">
      <ComparisonPanes {...comparison} />
    </Modal>
  )
}

function ComparisonPanes({ lessonId, items, selected, onSelect, excerpt }: ComparisonProps) {
  const narrow = useIsNarrow()
  const [showSource, setShowSource] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const previous = useRef<HTMLButtonElement>(null)
  const textPane = useRef<HTMLElement>(null)
  const sourcePane = useRef<HTMLElement>(null)
  const lastFocus = useRef<Element>(null)
  const textId = useId()
  const sourceId = useId()
  const issue = selected && issueOf(selected)
  const index = selected ? items.indexOf(selected) : -1
  const previousIssue = index > 0 ? items[index - 1] : undefined
  const nextIssue = index >= 0 ? items[index + 1] : undefined
  const textHidden = narrow && showSource
  const sourceHidden = narrow && !showSource

  useLayoutEffect(() => {
    // Il browser può aver già tolto il focus al controllo nascosto dalla rotazione.
    const active = document.activeElement === document.body ? lastFocus.current : document.activeElement
    if (!narrow && active === toggle.current) previous.current?.focus()
    if ((textHidden && textPane.current?.contains(active)) || (sourceHidden && sourcePane.current?.contains(active))) toggle.current?.focus()
  }, [narrow, textHidden, sourceHidden])

  useLayoutEffect(() => {
    if (textPane.current) textPane.current.scrollTop = 0
    if (sourcePane.current) sourcePane.current.scrollTop = 0
  }, [issue?.id])

  if (!issue) return <p className="mt-3 text-meta text-muted-foreground">Nessuna segnalazione da confrontare.</p>

  return (
    <div className="mt-3 space-y-3" onFocusCapture={(event) => { lastFocus.current = event.target }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Naviga tra le segnalazioni">
          <IconButton ref={previous} label="Segnalazione precedente" icon={ChevronLeft} disabled={!previousIssue}
            onClick={() => { if (previousIssue) onSelect(issueOf(previousIssue).id) }} />
          <p role="status" className="text-meta tabular-nums">Segnalazione {index + 1} di {items.length}</p>
          <IconButton label="Segnalazione successiva" icon={ChevronRight} disabled={!nextIssue}
            onClick={() => { if (nextIssue) onSelect(issueOf(nextIssue).id) }} />
        </div>
        <Button ref={toggle} hidden={!narrow} aria-controls={showSource ? textId : sourceId} variant="outline" size="sm"
          className="h-(--control-size)" onClick={() => setShowSource(value => !value)}>
          {showSource ? 'Torna al testo' : 'Mostra la fonte'}
        </Button>
      </div>
      <div className="grid h-[min(60dvh,38rem)] grid-cols-1 grid-rows-1 gap-3 min-[900px]:grid-cols-2">
        <section ref={textPane} id={textId} aria-label="Testo della segnalazione" tabIndex={0} inert={textHidden}
          className={cn(paneClass, 'col-start-1 space-y-2', textHidden && 'invisible')}>
          <h3 className="text-body font-semibold">Testo</h3>
          <p className="text-meta text-muted-foreground">{issueLabels[issue.type]}{issue.unit_id && ` · Unità ${issue.unit_id}`}</p>
          <p className="whitespace-pre-wrap">{excerpt}</p>
        </section>
        <section ref={sourcePane} id={sourceId} aria-label="Fonte della segnalazione" tabIndex={0} inert={sourceHidden}
          className={cn(paneClass, 'col-start-1 space-y-2 min-[900px]:col-start-2', sourceHidden && 'invisible')}>
          <h3 className="text-body font-semibold">Fonte</h3>
          {issue.prova ? (
            <>
              <p className="text-meta"><MathText text={issue.prova} /></p>
              <Suspense fallback={loadingSource}>
                <ReviewSourcePage lessonId={lessonId} proof={issue.prova} />
              </Suspense>
            </>
          ) : issue.source_quote ? (
            <>
              <p className="text-meta text-muted-foreground">Trascritto</p>
              <p><MathText text={issue.source_quote} /></p>
            </>
          ) : <p className="text-meta text-muted-foreground">Nessuna fonte citata.</p>}
        </section>
      </div>
    </div>
  )
}
