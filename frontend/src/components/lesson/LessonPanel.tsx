import { ArrowLeft, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { Schemas } from '@/api/client'
import { IconButton } from '@/components/ui/icon-button'
import { DetailsPanel } from './panels/DetailsPanel'
import { ReviewPanel } from './panels/ReviewPanel'
import { QuestionsPanel } from './panels/QuestionsPanel'
import { ClassifierPanel } from './panels/ClassifierPanel'
import { EnrichmentPanel } from './panels/EnrichmentPanel'
import { StudyNotesPanel } from './panels/StudyNotesPanel'
import { PANEL_ID, type PanelView } from '@/lib/lessonPanel'
import { useIsNarrow } from '@/lib/phone'

type Section = Schemas['DocumentSection']

const TITLES: Record<PanelView, string> = {
  dettagli: 'Dettagli',
  verifica: 'Verifica',
  domande: 'Domande',
  classificatore: 'Classificatore',
  arricchimento: 'Arricchimento',
  note: 'Messaggi salvati',
}

const getRemInPx = () => {
  if (typeof window === 'undefined') return 16
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

const getLimits = () => {
  const rem = getRemInPx()
  const minWidth = 24 * rem
  const maxWidth =
    typeof window !== 'undefined'
      ? Math.max(minWidth, Math.min(window.innerWidth * 0.6, window.innerWidth - 480))
      : minWidth
  return { minWidth, maxWidth }
}

type ResizablePanelView = 'arricchimento' | 'domande'

const RESIZABLE_STORAGE_KEYS: Record<ResizablePanelView, string> = {
  arricchimento: 'rt.panel.enrichment.width',
  domande: 'rt.panel.questions.width',
}

const isResizableView = (view: PanelView): view is ResizablePanelView =>
  view === 'arricchimento' || view === 'domande'

const getInitialPanelWidth = (storageKey: string) => {
  const { minWidth, maxWidth } = getLimits()
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) {
      const num = parseFloat(saved)
      if (Number.isFinite(num)) {
        return Math.max(minWidth, Math.min(maxWidth, num))
      }
    }
  } catch {
    // Ignore storage errors
  }
  return minWidth
}

/** Contenitore comune: un pannello per volta, chiusura con X o Esc. */
export function LessonPanel({
  view,
  lesson,
  sections,
  editingDocument,
  metadataHighlight,
  beforeReviewAction,
  onClose,
  onSwitchView,
  selectionContext,
  onClearSelection,
  selectedNoteId,
  onSelectNote,
  droppedSourceFiles,
  onDroppedSourceFilesConsumed,
}: {
  view: PanelView
  lesson: Schemas['LessonDetail']
  sections: Section[]
  editingDocument: boolean
  metadataHighlight?: number
  beforeReviewAction?: () => Promise<void>
  onClose: () => void
  onSwitchView?: (view: PanelView) => void
  selectionContext?: { units?: string[]; text?: string } | null
  onClearSelection?: () => void
  selectedNoteId?: number | null
  onSelectNote?: (noteId: number | null) => void
  droppedSourceFiles?: File[]
  onDroppedSourceFilesConsumed?: () => void
}) {
  const [panelWidths, setPanelWidths] = useState<Record<ResizablePanelView, number>>(() => ({
    arricchimento: getInitialPanelWidth(RESIZABLE_STORAGE_KEYS.arricchimento),
    domande: getInitialPanelWidth(RESIZABLE_STORAGE_KEYS.domande),
  }))
  const isNarrow = useIsNarrow()
  const dragRef = useRef<{ x: number; width: number } | null>(null)
  // Classificatore e Messaggi salvati si aprono dai Dettagli: la freccia ci riporta alla stessa altezza.
  const asideRef = useRef<HTMLElement>(null)
  const detailsScroll = useRef(0)
  const lastView = useRef(view)
  useEffect(() => {
    const aside = asideRef.current
    if (lastView.current !== view && view === 'dettagli' && aside && metadataHighlight === undefined) {
      const top = detailsScroll.current
      requestAnimationFrame(() => { aside.scrollTop = top })
    }
    lastView.current = view
  }, [view, metadataHighlight])
  const backToDetails = view === 'classificatore' || view === 'note'
  const resizable = isResizableView(view)
  const activeWidth = resizable ? panelWidths[view] : getLimits().minWidth

  const resize = useCallback((next: number) => {
    if (!isResizableView(view)) return
    const { minWidth, maxWidth } = getLimits()
    const value = Math.max(minWidth, Math.min(maxWidth, next))
    setPanelWidths((prev) => ({ ...prev, [view]: value }))
    try {
      localStorage.setItem(RESIZABLE_STORAGE_KEYS[view], String(Math.round(value)))
    } catch {
      // Ignore storage errors
    }
  }, [view])

  useEffect(() => {
    if (resizable && !isNarrow) {
      document.documentElement.style.setProperty('--rt-panel-width', `${activeWidth}px`)
    } else {
      document.documentElement.style.setProperty('--rt-panel-width', '24rem')
    }
    return () => {
      document.documentElement.style.setProperty('--rt-panel-width', '24rem')
    }
  }, [resizable, isNarrow, activeWidth])

  useEffect(() => {
    if (!isResizableView(view)) return
    const clampOnResize = () => {
      const { minWidth, maxWidth } = getLimits()
      setPanelWidths((prev) => ({
        ...prev,
        [view]: Math.max(minWidth, Math.min(maxWidth, prev[view])),
      }))
    }
    window.addEventListener('resize', clampOnResize)
    return () => window.removeEventListener('resize', clampOnResize)
  }, [view])

  useEffect(() => {
    const handleWindowPointerMove = (e: PointerEvent) => {
      if (dragRef.current) {
        resize(dragRef.current.width + (dragRef.current.x - e.clientX))
      }
    }
    const handleWindowPointerUp = () => {
      dragRef.current = null
    }
    window.addEventListener('pointermove', handleWindowPointerMove)
    window.addEventListener('pointerup', handleWindowPointerUp)
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove)
      window.removeEventListener('pointerup', handleWindowPointerUp)
    }
  }, [resize])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isSelectionDomande = view === 'domande' && Boolean(selectionContext?.units && selectionContext.units.length > 0)
  const unitsText = selectionContext?.units
    ? selectionContext.units.length === 2
      ? `${selectionContext.units[0]} e ${selectionContext.units[1]}`
      : selectionContext.units.join(', ')
    : ''
  const panelTitle = isSelectionDomande ? `Domande unità ${unitsText}` : TITLES[view]

  const limits = getLimits()

  return (
    <>
      {resizable && !isNarrow && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Larghezza del pannello"
          aria-valuenow={Math.round(activeWidth)}
          aria-valuemin={Math.round(limits.minWidth)}
          aria-valuemax={Math.round(limits.maxWidth)}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              resize(activeWidth + (e.key === 'ArrowLeft' ? 32 : -32))
            }
          }}
          onDoubleClick={() => {
            const { minWidth } = getLimits()
            resize(minWidth)
          }}
          onPointerDown={(e) => {
            dragRef.current = { x: e.clientX, width: activeWidth }
            if (e.currentTarget.setPointerCapture) {
              try {
                e.currentTarget.setPointerCapture(e.pointerId)
              } catch {
                // Ignore capture errors in tests
              }
            }
          }}
          onPointerMove={(e) => {
            if (dragRef.current) {
              resize(dragRef.current.width + (dragRef.current.x - e.clientX))
            }
          }}
          onPointerUp={(e) => {
            dragRef.current = null
            if (e.currentTarget.releasePointerCapture) {
              try {
                e.currentTarget.releasePointerCapture(e.pointerId)
              } catch {
                // Ignore
              }
            }
          }}
          onPointerCancel={() => {
            dragRef.current = null
          }}
          className="rt-panel-resize group hidden cursor-ew-resize items-center justify-center min-[900px]:flex"
        >
          <div className="h-full w-[2px] transition-colors group-hover:bg-border group-focus-visible:bg-border" />
        </div>
      )}
      <aside
        ref={asideRef}
        onScroll={view === 'dettagli' ? (e) => { detailsScroll.current = e.currentTarget.scrollTop } : undefined}
        id={PANEL_ID}
        aria-label={panelTitle}
        data-testid="lesson-panel"
        data-menu-bounds
        data-view={view}
        data-overlay={isNarrow || undefined}
        className="fixed z-10 flex flex-col overflow-y-auto rounded-lg max-md:rounded-b-none bg-background px-4 pb-6 pt-3 rt-panel-container max-[899px]:z-40 max-md:max-h-[80dvh] max-md:pb-[calc(80px+env(safe-area-inset-bottom))] data-[view=arricchimento]:[scrollbar-gutter:stable] max-md:data-[view=arricchimento]:h-[80dvh]"
      >
        <div className="mb-3 flex items-center gap-2">
          {backToDetails && onSwitchView && (
            <IconButton label="Torna ai Dettagli" icon={ArrowLeft} onClick={() => onSwitchView('dettagli')} className="-ml-2" data-testid="panel-back-to-details" />
          )}
          <h2 className="min-w-0 flex-1 text-body font-semibold">{panelTitle}</h2>
          <IconButton label="Chiudi il pannello" icon={X} onClick={onClose} className="-mr-2" />
        </div>
        <div key={view} className="rt-panel-body-switch flex flex-col flex-1">
          {view === 'dettagli' && (
            <DetailsPanel
              lesson={lesson}
              sections={sections}
              editingDocument={editingDocument}
              metadataHighlight={metadataHighlight}
              droppedFiles={droppedSourceFiles}
              onDroppedFilesConsumed={onDroppedSourceFilesConsumed}
            />
          )}
          {view === 'verifica' && <ReviewPanel lesson={lesson} beforeAction={beforeReviewAction} />}
          {view === 'domande' && (
            <QuestionsPanel
              lessonId={lesson.id}
              selectedUnits={selectionContext?.units}
              selectedText={selectionContext?.text}
              onSwitchToClassifier={() => onSwitchView?.('classificatore')}
              onClearSelection={onClearSelection}
            />
          )}
          {view === 'classificatore' && <ClassifierPanel lessonId={lesson.id} />}
          {view === 'arricchimento' && <EnrichmentPanel lessonId={lesson.id} />}
          {view === 'note' && (
            <StudyNotesPanel
              lessonId={lesson.id}
              selectedNoteId={selectedNoteId}
              onSelectNote={onSelectNote}
            />
          )}
        </div>
      </aside>
    </>
  )
}

