import { CheckSquare, ChevronDown, FileText, Plus, Scissors, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import type { LessonImage } from '@/api/images'
import { Tooltip } from '@/components/ui/tooltip'
import { useMenuPosition } from '@/lib/useMenuPosition'
import { cn } from '@/lib/utils'
import { startDragPreview, stopDragPreview } from '../dragPreview'
import {
  flashAndScroll,
  groupMediaImages,
  isSinglePhoto,
  photoCaption,
  type DocUnit,
  type MediaGrouping,
} from './mediaGalleryUtils'
import { UnitPicker } from './UnitPicker'

interface MediaGalleryProps {
  lessonId?: number
  images: LessonImage[]
  selectedNames: Set<string>
  view?: 'rows' | 'grid'
  /** Raggruppamento: per file (foto singole insieme) o per sezione della lezione. */
  grouping?: MediaGrouping
  sectionTitles?: Record<string, string>
  /** Unità valide nel documento (sezioni ## N. e sottounità ### N.M). */
  units?: DocUnit[]
  /** True solo quando l'editor è aperto e modificabile (non in sola lettura). */
  editable?: boolean
  onToggleSelect: (name: string) => void
  onSelectRange: (names: string[]) => void
  onSelectGroup: (groupImages: LessonImage[]) => void
  onSelectAll: () => void
  onClearSelection: () => void
  onOpenViewer: (flatIndex: number) => void
  onCrop?: (image: LessonImage) => void
  onScrollToMedia?: (target: { imageName?: string | null; unitId?: string | null }) => void
  onMoveImageToUnit?: (image: LessonImage, fromUnit: string, toUnit: string) => void
  onAddImageToUnit?: (image: LessonImage, toUnit: string) => void
  onRemoveImageFromUnit?: (image: LessonImage, fromUnit: string) => void
}

const MAX_VISIBLE_CHIPS = 2

interface UnitChipProps {
  unitId: string
  title?: string
  flashing: boolean
  editable: boolean
  onClick: () => void
  onStartMove: () => void
  onRemove?: () => void
}

function UnitChip({
  unitId,
  title,
  flashing,
  editable,
  onClick,
  onStartMove,
  onRemove,
}: UnitChipProps) {
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressTriggeredRef = useRef(false)
  const tooltipText = title ? `${unitId} ${title}` : unitId

  const clearLongPress = () => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current)
      longPressRef.current = null
    }
  }

  useEffect(() => clearLongPress, [])

  const chip = (
    <Tooltip content={tooltipText} side="top" describe={false}>
      {(trigger) => (
        <button
          type="button"
          aria-label={`Vai a ${unitId}`}
          data-testid={`unit-chip-${unitId}`}
          {...trigger}
          onPointerDown={(e) => {
            e.stopPropagation()
            trigger.onPointerDown()
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            if (longPressTriggeredRef.current) {
              longPressTriggeredRef.current = false
              return
            }
            onClick()
          }}
          onDoubleClick={(e) => {
            e.stopPropagation()
            if (editable) onStartMove()
          }}
          onTouchStart={(e) => {
            e.stopPropagation()
            if (!editable) return
            longPressTriggeredRef.current = false
            clearLongPress()
            longPressRef.current = setTimeout(() => {
              longPressTriggeredRef.current = true
              onStartMove()
            }, 500)
          }}
          onTouchEnd={(e) => {
            e.stopPropagation()
            clearLongPress()
          }}
          onTouchMove={(e) => {
            e.stopPropagation()
            clearLongPress()
          }}
          className={cn(
            'inline-flex h-5 shrink-0 cursor-pointer items-center rounded bg-muted px-1.5 font-mono text-[11px] font-semibold leading-none text-foreground transition-colors hover:bg-primary/15 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring',
            onRemove && 'pr-4',
            flashing && 'rt-unit-chip-flash',
          )}
        >
          {unitId}
        </button>
      )}
    </Tooltip>
  )

  if (!onRemove) return chip

  return (
    <span className="group/chip relative inline-flex shrink-0 items-center">
      {chip}
      <button
        type="button"
        aria-label={`Togli da ${unitId}`}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
        className="absolute right-0.5 flex size-3.5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-muted-foreground/20 hover:text-foreground focus:opacity-100 group-hover/chip:opacity-100 group-focus-within/chip:opacity-100"
      >
        <X className="size-2.5" aria-hidden />
      </button>
    </span>
  )
}

interface MediaCellProps {
  img: LessonImage
  flatIndex: number
  isSelected: boolean
  view: 'rows' | 'grid'
  lessonId?: number
  units: DocUnit[]
  unitTitleMap: Map<string, string>
  editable: boolean
  isPeekActive?: boolean
  onImageClick: (img: LessonImage, flatIndex: number, e: React.MouseEvent | boolean) => void
  onDragStart: (e: React.DragEvent, img: LessonImage) => void
  onOpenViewer: (flatIndex: number) => void
  onScrollToMedia?: (target: { imageName?: string | null; unitId?: string | null }) => void
  onMoveImageToUnit?: (image: LessonImage, fromUnit: string, toUnit: string) => void
  onAddImageToUnit?: (image: LessonImage, toUnit: string) => void
  onRemoveImageFromUnit?: (image: LessonImage, fromUnit: string) => void
  startLongPress: (index: number) => void
  cancelLongPress: () => void
  onPointerDown: (
    e: React.PointerEvent,
    img: LessonImage,
    captionLabel: string,
    unitText: string | null,
  ) => void
  onPointerMove: (e: React.PointerEvent) => void
  cancelPeekTimer: () => void
}

function MediaCell({
  img,
  flatIndex,
  isSelected,
  view,
  lessonId: _lessonId,
  units,
  unitTitleMap,
  editable,
  isPeekActive: _isPeekActive,
  onImageClick,
  onDragStart,
  onOpenViewer,
  onScrollToMedia,
  onMoveImageToUnit,
  onAddImageToUnit,
  onRemoveImageFromUnit,
  startLongPress,
  cancelLongPress,
  onPointerDown,
  onPointerMove,
  cancelPeekTimer,
}: MediaCellProps) {
  const imageUnits = img.in_document && img.units ? img.units : []
  const unitText = imageUnits.length > 0 ? imageUnits.join(', ') : null
  const isUnplaced = Boolean(img.unplaced && !img.in_document)
  const unplacedLabel = img.suggested_macro
    ? `Da collocare · forse sez. ${img.suggested_macro}`
    : 'Da collocare'
  const canEditUnits = editable && img.source !== 'enrichment'

  const [pickerState, setPickerState] = useState<
    | null
    | { mode: 'add'; inPopover: boolean }
    | { mode: 'move'; fromUnit: string; inPopover: boolean }
  >(null)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [flashingUnit, setFlashingUnit] = useState<string | null>(null)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const overflowRootRef = useRef<HTMLDivElement>(null)
  const overflowPanelRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const popoverPos = useMenuPosition(popoverOpen, overflowRootRef, overflowPanelRef)

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!popoverOpen) return
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (
        !target ||
        overflowRootRef.current?.contains(target) ||
        overflowPanelRef.current?.contains(target) ||
        target.closest('[data-unit-picker-listbox]')
      ) {
        return
      }
      setPopoverOpen(false)
      setPickerState((cur) => (cur?.inPopover ? null : cur))
    }
    const onKeyDownOutside = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPopoverOpen(false)
        setPickerState((cur) => (cur?.inPopover ? null : cur))
        overflowRootRef.current?.querySelector('button')?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDownOutside)
    document.addEventListener('keydown', onKeyDownOutside, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDownOutside)
      document.removeEventListener('keydown', onKeyDownOutside, true)
    }
  }, [popoverOpen])

  const triggerFlash = useCallback((unitId: string) => {
    setFlashingUnit(unitId)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => {
      setFlashingUnit(null)
    }, 620)
  }, [])

  let fullCaption: string
  let shortCaption: string
  if (isSinglePhoto(img) && !img.crop_index) {
    // Le foto stanno nel gruppo «Foto» o in una sezione: «Pag. 1» non direbbe quale foto è.
    fullCaption = img.source_name ? photoCaption(img.source_name) : img.alt_text || 'Foto'
    shortCaption = fullCaption
  } else if (img.crop_index) {
    fullCaption = `Pag. ${img.page} · ritaglio ${img.crop_index}`
    shortCaption = `p. ${img.page} · r. ${img.crop_index}`
  } else if (img.page != null) {
    fullCaption = `Pag. ${img.page}`
    shortCaption = `p. ${img.page}`
  } else {
    fullCaption = img.alt_text || 'Immagine'
    shortCaption = fullCaption
  }

  let ariaLabel: string
  const unplacedSuffix = img.suggested_macro
    ? `, da collocare, forse sezione ${img.suggested_macro}: trascinala nel testo`
    : ', da collocare: trascinala nel testo'
  if (img.page != null) {
    if (img.in_document && unitText) {
      ariaLabel = `Pagina ${img.page}, usata in ${unitText}`
    } else if (isUnplaced) {
      ariaLabel = `Pagina ${img.page}${unplacedSuffix}`
    } else {
      ariaLabel = `Pagina ${img.page}, non usata`
    }
  } else if (isUnplaced) {
    ariaLabel = `${fullCaption}${unplacedSuffix}`
  } else {
    const unitLabel = unitText ?? (img.source === 'pdf' ? 'da PDF' : 'non assegnata')
    ariaLabel = fullCaption.includes(unitLabel)
      ? `${fullCaption}: vai nel testo`
      : `${fullCaption} ${unitLabel}: vai nel testo`
  }

  const visibleUnits = imageUnits.slice(0, MAX_VISIBLE_CHIPS)
  const hiddenUnits = imageUnits.slice(MAX_VISIBLE_CHIPS)
  const hiddenCount = hiddenUnits.length
  const flashingInHidden = flashingUnit !== null && hiddenUnits.includes(flashingUnit)

  const handleAlreadyPresent = (unitId: string) => {
    setPickerState(null)
    triggerFlash(unitId)
  }

  const handleCancelPicker = () => {
    setPickerState(null)
  }

  const addButton = (inPopover: boolean) => (
    <Tooltip content="Aggiungi a un'unità" side="top" describe={false} disabled={!canEditUnits}>
      {(trigger) => (
        <button
          type="button"
          aria-label="Aggiungi a un'unità"
          disabled={!canEditUnits}
          data-testid={inPopover ? 'unit-add-popover-button' : 'unit-add-button'}
          {...trigger}
          onPointerDown={(e) => {
            e.stopPropagation()
            trigger.onPointerDown()
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            if (!canEditUnits) return
            setPickerState({ mode: 'add', inPopover })
          }}
          className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border border-dashed border-border text-muted-foreground transition-colors hover:border-foreground/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="size-3" aria-hidden />
        </button>
      )}
    </Tooltip>
  )

  const unitChips = (
    <>
      {visibleUnits.map((unitId) =>
        pickerState?.mode === 'move' && !pickerState.inPopover && pickerState.fromUnit === unitId ? (
          <UnitPicker
            key={unitId}
            mode="move"
            units={units}
            currentUnits={imageUnits}
            fromUnit={unitId}
            onSelect={(toUnit) => {
              setPickerState(null)
              onMoveImageToUnit?.(img, unitId, toUnit)
            }}
            onCancel={handleCancelPicker}
          />
        ) : (
          <UnitChip
            key={unitId}
            unitId={unitId}
            title={unitTitleMap.get(unitId)}
            flashing={flashingUnit === unitId}
            editable={canEditUnits}
            onClick={() => onScrollToMedia?.({ imageName: img.name, unitId })}
            onStartMove={() => setPickerState({ mode: 'move', fromUnit: unitId, inPopover: false })}
          />
        ),
      )}
      {hiddenCount > 0 && (
        <div ref={overflowRootRef} className="relative inline-flex shrink-0">
          <Tooltip content={`Altre ${hiddenCount} unità`} side="top" describe={false}>
            {(trigger) => (
              <button
                type="button"
                aria-label="Mostra tutte le unità"
                aria-haspopup="dialog"
                aria-expanded={popoverOpen}
                aria-controls={popoverOpen ? popoverId : undefined}
                data-testid="unit-chips-overflow"
                {...trigger}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  trigger.onPointerDown()
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  setPopoverOpen((v) => !v)
                }}
                className={cn(
                  'inline-flex h-5 shrink-0 cursor-pointer items-center rounded bg-muted px-1.5 font-mono text-[11px] font-semibold leading-none text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
                  flashingInHidden && 'rt-unit-chip-flash',
                )}
              >
                +{hiddenCount}
              </button>
            )}
          </Tooltip>
          {popoverOpen &&
            createPortal(
              <div
                ref={overflowPanelRef}
                id={popoverId}
                role="dialog"
                aria-label="Tutte le unità"
                data-testid="unit-chips-popover"
                style={popoverPos.style}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                className="fixed z-50 flex max-w-[260px] flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card p-2 shadow-panel"
              >
                {imageUnits.map((unitId) =>
                  pickerState?.mode === 'move' && pickerState.inPopover && pickerState.fromUnit === unitId ? (
                    <UnitPicker
                      key={unitId}
                      mode="move"
                      units={units}
                      currentUnits={imageUnits}
                      fromUnit={unitId}
                      onSelect={(toUnit) => {
                        setPickerState(null)
                        onMoveImageToUnit?.(img, unitId, toUnit)
                      }}
                      onCancel={handleCancelPicker}
                    />
                  ) : (
                    <UnitChip
                      key={unitId}
                      unitId={unitId}
                      title={unitTitleMap.get(unitId)}
                      flashing={flashingUnit === unitId}
                      editable={canEditUnits}
                      onClick={() => onScrollToMedia?.({ imageName: img.name, unitId })}
                      onStartMove={() => setPickerState({ mode: 'move', fromUnit: unitId, inPopover: true })}
                      onRemove={
                        canEditUnits
                          ? () => onRemoveImageFromUnit?.(img, unitId)
                          : undefined
                      }
                    />
                  ),
                )}
                {pickerState?.mode === 'add' && pickerState.inPopover ? (
                  <UnitPicker
                    mode="add"
                    units={units}
                    currentUnits={imageUnits}
                    onSelect={(toUnit) => {
                      setPickerState(null)
                      onAddImageToUnit?.(img, toUnit)
                    }}
                    onAlreadyPresent={handleAlreadyPresent}
                    onCancel={handleCancelPicker}
                  />
                ) : (
                  addButton(true)
                )}
              </div>,
              popoverPos.host,
            )}
        </div>
      )}
      {pickerState?.mode === 'add' && !pickerState.inPopover ? (
        <UnitPicker
          mode="add"
          units={units}
          currentUnits={imageUnits}
          onSelect={(toUnit) => {
            setPickerState(null)
            onAddImageToUnit?.(img, toUnit)
          }}
          onAlreadyPresent={handleAlreadyPresent}
          onCancel={handleCancelPicker}
        />
      ) : (
        addButton(false)
      )}
    </>
  )

  return (
    <div
      className={cn('group relative flex flex-col gap-1 min-w-0', view === 'rows' && 'w-full')}
      data-testid={`media-cell-${img.name}`}
      data-image-name={img.name}
    >
      <button
        type="button"
        data-image-name={img.name}
        draggable={img.source !== 'enrichment'}
        onDragStart={(e) => onDragStart(e, img)}
        onDragEnd={() => {
          stopDragPreview()
        }}
        aria-label={ariaLabel}
        aria-pressed={isSelected}
        className={cn(
          'relative w-full rounded-lg border bg-muted overflow-hidden cursor-pointer transition-all',
          view === 'rows' ? 'aspect-video' : 'aspect-[4/3]',
          !img.in_document && !isUnplaced && !isSelected && 'opacity-70 hover:opacity-100',
          isSelected
            ? 'outline-2 outline-primary outline-offset-1 border-primary ring-2 ring-primary/20'
            : 'hover:border-foreground/40',
        )}
        onPointerDown={(e) => onPointerDown(e, img, fullCaption, unitText)}
        onPointerMove={onPointerMove}
        onPointerUp={cancelPeekTimer}
        onPointerLeave={cancelPeekTimer}
        onClick={(e) => onImageClick(img, flatIndex, e)}
        onDoubleClick={() => { if (img.url) onOpenViewer(flatIndex) }}
        onTouchStart={() => { if (img.url) startLongPress(flatIndex) }}
        onTouchEnd={cancelLongPress}
        onTouchMove={cancelLongPress}
      >
        {img.url ? (
          <img
            src={img.url}
            alt={img.alt_text || img.name}
            className="size-full object-contain pointer-events-none select-none"
            loading="lazy"
          />
        ) : (
          <div
            className="flex size-full flex-col items-start gap-1.5 bg-muted p-2.5 text-left text-foreground pointer-events-none select-none"
            data-testid="text-excerpt-card"
          >
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <p className="text-[11px] leading-snug text-muted-foreground line-clamp-6">
              {img.text_excerpt || img.alt_text || img.name}
            </p>
          </div>
        )}
        <span
          className={cn(
            'absolute left-1.5 top-1.5 flex size-4.5 items-center justify-center rounded-full text-[11px] font-bold transition-opacity',
            isSelected
              ? 'bg-primary text-primary-foreground opacity-100'
              : 'bg-black/45 text-white opacity-0 group-hover:opacity-100',
          )}
          aria-hidden
        >
          ✓
        </span>
        {Boolean(img.crop_of || img.crop_index) && (
          <span
            className="absolute right-1.5 bottom-1.5 flex size-5 items-center justify-center rounded-md bg-accent text-accent-foreground shadow-sm pointer-events-none"
            data-testid="crop-badge"
            aria-label="Ritaglio"
          >
            <Scissors className="size-3" aria-hidden />
          </span>
        )}
        {img.interactive && (
          <span
            className="absolute left-1.5 bottom-1.5 rounded bg-black/60 px-1 py-0.5 text-[10px] font-medium text-white shadow-sm pointer-events-none"
            data-testid="interactive-badge"
          >
            Interattiva
          </span>
        )}
        {!img.descritta && (
          <span
            className="absolute right-1.5 top-1.5 size-2 rounded-full bg-warning pointer-events-none"
            data-testid="undescribed-dot"
            title="Da descrivere"
            aria-hidden
          />
        )}
      </button>

      {view === 'rows' ? (
        <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2 overflow-hidden text-meta text-muted-foreground tabular-nums">
          <span className="min-w-0 truncate" title={fullCaption}>{shortCaption}</span>
          <div className="flex shrink-0 flex-nowrap items-center gap-1">
            {isUnplaced && (
              <span className="truncate font-medium text-warning">{unplacedLabel}</span>
            )}
            {unitChips}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden text-meta text-muted-foreground tabular-nums">
          <span className="min-w-0 truncate font-mono" title={fullCaption}>{shortCaption}</span>
          {isUnplaced && (
            <span className="min-w-0 truncate font-medium text-warning">{unplacedLabel}</span>
          )}
          <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-1">
            {unitChips}
          </div>
        </div>
      )}
    </div>
  )
}

export function MediaGallery({
  lessonId,
  images,
  selectedNames,
  view = 'rows',
  grouping = 'file',
  sectionTitles,
  units = [],
  editable = false,
  onToggleSelect,
  onSelectRange,
  onSelectGroup,
  onSelectAll,
  onClearSelection,
  onOpenViewer,
  onScrollToMedia,
  onMoveImageToUnit,
  onAddImageToUnit,
  onRemoveImageFromUnit,
}: MediaGalleryProps) {
  const unitTitleMap = new Map(units.map((u) => [u.id, u.title]))
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const lastClickedIndexRef = useRef<number | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [peek, setPeek] = useState<{ img: LessonImage; captionLabel: string; unitText: string | null } | null>(null)
  const peekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerStartPosRef = useRef<{ x: number; y: number } | null>(null)
  const peekShownRef = useRef<boolean>(false)

  const cancelPeekTimer = useCallback(() => {
    if (peekTimerRef.current) {
      clearTimeout(peekTimerRef.current)
      peekTimerRef.current = null
    }
    pointerStartPosRef.current = null
  }, [])

  useEffect(() => {
    if (!peek) return

    const closePeek = () => {
      setPeek(null)
      // Il clic che segue il rilascio (se cade sulla miniatura) è già passato: poi un clic vale di nuovo.
      setTimeout(() => { peekShownRef.current = false }, 0)
    }

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation() // Esc chiude solo l'anteprima, non toglie la selezione
        closePeek()
      }
    }

    window.addEventListener('pointerup', closePeek)
    window.addEventListener('blur', closePeek)
    window.addEventListener('keydown', onKeyDown, true)

    return () => {
      window.removeEventListener('pointerup', closePeek)
      window.removeEventListener('blur', closePeek)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [peek])

  const handlePointerDown = useCallback((
    e: React.PointerEvent,
    img: LessonImage,
    captionLabel: string,
    unitText: string | null,
  ) => {
    if (view !== 'grid' || !img.url) return
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return

    cancelPeekTimer()
    pointerStartPosRef.current = { x: e.clientX, y: e.clientY }

    peekTimerRef.current = setTimeout(() => {
      setPeek({ img, captionLabel, unitText })
      peekShownRef.current = true
      peekTimerRef.current = null
    }, 350)
  }, [view, cancelPeekTimer])

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!pointerStartPosRef.current || !peekTimerRef.current) return
    const dx = Math.abs(e.clientX - pointerStartPosRef.current.x)
    const dy = Math.abs(e.clientY - pointerStartPosRef.current.y)
    if (dx > 5 || dy > 5) {
      cancelPeekTimer()
    }
  }, [cancelPeekTimer])

  const groups = groupMediaImages(images, grouping, sectionTitles)
  const flatImages = groups.flatMap((g) => g.images)
  const pendingFlashRef = useRef<string | null>(null)

  useEffect(() => {
    if (pendingFlashRef.current) {
      const clean = pendingFlashRef.current
      const el =
        document.querySelector(`[data-testid="media-cell-${CSS.escape(clean)}"]`) ??
        document.querySelector(`[data-image-name="${CSS.escape(clean)}"]`)
      if (el) {
        pendingFlashRef.current = null
        flashAndScroll(el)
      }
    }
  }, [collapsedGroups])

  useEffect(() => {
    const handleMediaSelect = (e: Event) => {
      const custom = e as CustomEvent<{ name: string }>
      const name = custom.detail?.name
      if (!name) return
      const clean = name.split('#')[0]

      const targetGroup = groups.find((g) => g.images.some((img) => img.name === clean))
      const isCollapsed = targetGroup ? collapsedGroups.has(targetGroup.name) : false

      if (targetGroup && isCollapsed) {
        pendingFlashRef.current = clean
        setCollapsedGroups((prev) => {
          if (!prev.has(targetGroup.name)) return prev
          const next = new Set(prev)
          next.delete(targetGroup.name)
          return next
        })
      } else {
        const el =
          document.querySelector(`[data-testid="media-cell-${CSS.escape(clean)}"]`) ??
          document.querySelector(`[data-image-name="${CSS.escape(clean)}"]`)
        if (el) {
          flashAndScroll(el)
        }
      }
    }

    window.addEventListener('rt-media-select', handleMediaSelect)
    return () => window.removeEventListener('rt-media-select', handleMediaSelect)
  }, [groups, collapsedGroups])

  const toggleGroup = useCallback((groupName: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupName)) next.delete(groupName)
      else next.add(groupName)
      return next
    })
  }, [])

  const handleDragStart = useCallback(
    (e: React.DragEvent, img: LessonImage) => {
      cancelPeekTimer()
      if (peekShownRef.current) {
        e.preventDefault()
        return
      }
      if (!img.url) {
        const text =
          img.text_excerpt ||
          (img.page != null ? `Fonte: ${img.source_name}, pag. ${img.page}` : img.alt_text || img.name)
        e.dataTransfer.setData('text/plain', text)
        e.dataTransfer.effectAllowed = 'copy'
        return
      }
      const isSelected = selectedNames.has(img.name)
      // I media dell'arricchimento stanno in assets/enrichment e arrivano nel testo col loro
      // blocco: trascinati come immagini normali diventerebbero un link rotto in assets/images.
      const dragged = (isSelected
        ? flatImages.filter((i) => selectedNames.has(i.name))
        : [img]).filter((i) => i.source !== 'enrichment' && Boolean(i.url))
      if (dragged.length === 0) {
        e.preventDefault()
        return
      }

      const payload = dragged.map((item) => ({
        path: item.in_assets ? `assets/images/${item.name}` : item.url,
        alt_text:
          item.alt_text ||
          (item.page ? `${item.source_name}, pagina ${item.page}` : item.name),
        source_name: item.source_name,
        source: item.source,
        page: item.page,
        in_assets: item.in_assets,
        lessonId,
      }))

      e.dataTransfer.setData('application/x-rt-media-image', JSON.stringify(payload))
      e.dataTransfer.effectAllowed = 'copy'
      startDragPreview(e, {
        urls: dragged.map((i) => i.url),
        count: dragged.length,
      })
    },
    [cancelPeekTimer, selectedNames, flatImages, lessonId],
  )

  const handleImageClick = (
    img: LessonImage,
    flatIndex: number,
    e: React.MouseEvent | boolean,
  ) => {
    if (peekShownRef.current) {
      peekShownRef.current = false
      return
    }
    const shiftKey = typeof e === 'boolean' ? e : e.shiftKey
    if (shiftKey && lastClickedIndexRef.current !== null) {
      const start = Math.min(lastClickedIndexRef.current, flatIndex)
      const end = Math.max(lastClickedIndexRef.current, flatIndex)
      const rangeNames = flatImages.slice(start, end + 1).map((i) => i.name)
      onSelectRange(rangeNames)
    } else {
      onToggleSelect(img.name)
    }
    lastClickedIndexRef.current = flatIndex
    if (onScrollToMedia && img.in_document) {
      const targetUnit = img.units?.[0] ?? null
      onScrollToMedia({ imageName: img.name, unitId: targetUnit })
    }
  }

  const handleDoubleClick = (flatIndex: number) => {
    if (peekShownRef.current) {
      peekShownRef.current = false
      return
    }
    onOpenViewer(flatIndex)
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      onSelectAll()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClearSelection()
    }
  }

  const startLongPress = (index: number) => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = setTimeout(() => {
      onOpenViewer(index)
    }, 500)
  }

  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  return (
    <div
      className="flex flex-col gap-3 outline-none"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        const target = e.target as HTMLElement
        if (!target.closest('button, a, input, [role="button"]')) {
          onClearSelection()
        }
      }}
      role="region"
      aria-label="Galleria media della lezione"
      data-testid="media-gallery"
    >
      {groups.map((group) => {
        const isOpen = !collapsedGroups.has(group.name)
        const groupFlatStartIndex = group.flatStartIndex

        return (
          <div key={group.name} className="flex flex-col gap-2" data-testid={`media-group-${group.name}`}>
            {/* Header del gruppo */}
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-meta font-semibold text-foreground hover:text-primary transition-colors cursor-pointer"
                aria-expanded={isOpen}
                onClick={() => toggleGroup(group.name)}
              >
                <ChevronDown
                  className={cn('size-3.5 shrink-0 transition-transform duration-150', !isOpen && '-rotate-90')}
                  aria-hidden
                />
                <span className="truncate">{group.name}</span>
                <span className="shrink-0 text-meta font-normal text-muted-foreground tabular-nums">
                  {group.usedCount > 0
                    ? `${group.usedCount} usate su ${group.totalCount}`
                    : group.totalCount === 1 ? '1 pagina' : `${group.totalCount} pagine`}
                  {group.unplacedCount > 0 ? ` · ${group.unplacedCount} da collocare` : ''}
                </span>
              </button>

              {grouping === 'file' && group.hasForeignSource && (
                <Tooltip content="Sembra di un'altra lezione" side="top" describe={false}>
                  {(trigger) => (
                    <span
                      role="img"
                      tabIndex={0}
                      aria-label="Sembra di un'altra lezione"
                      data-testid="foreign-source-warning"
                      className="flex size-5 shrink-0 items-center justify-center rounded-sm text-warning focus-visible:outline-2 focus-visible:outline-ring"
                      {...trigger}
                    >
                      <TriangleAlert className="size-3.5" aria-hidden />
                    </span>
                  )}
                </Tooltip>
              )}

              <Tooltip content="Seleziona tutte le pagine di questa fonte" side="top">
                {(trigger) => (
                  <button
                    type="button"
                    aria-label="Seleziona tutte le pagine di questa fonte"
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer transition-colors"
                    {...trigger}
                    onClick={() => onSelectGroup(group.images)}
                  >
                    <CheckSquare className="size-4" aria-hidden />
                  </button>
                )}
              </Tooltip>
            </div>

            {/* Miniature */}
            {isOpen && (
              <div
                className={cn(
                  'pt-0.5',
                  view === 'rows'
                    ? 'flex flex-col gap-3'
                    : 'grid grid-cols-3 [grid-template-columns:repeat(auto-fill,minmax(96px,1fr))] gap-2.5',
                )}
                role="group"
                aria-label={group.name}
              >
                {group.images.map((img, idxInGroup) => {
                  const flatIndex = groupFlatStartIndex + idxInGroup
                  const isSelected = selectedNames.has(img.name)

                  return (
                    <MediaCell
                      key={img.name}
                      img={img}
                      flatIndex={flatIndex}
                      isSelected={isSelected}
                      view={view}
                      lessonId={lessonId}
                      units={units}
                      unitTitleMap={unitTitleMap}
                      editable={editable}
                      isPeekActive={Boolean(peek)}
                      onImageClick={handleImageClick}
                      onDragStart={handleDragStart}
                      onOpenViewer={handleDoubleClick}
                      onScrollToMedia={onScrollToMedia}
                      onMoveImageToUnit={onMoveImageToUnit}
                      onAddImageToUnit={onAddImageToUnit}
                      onRemoveImageFromUnit={onRemoveImageFromUnit}
                      startLongPress={startLongPress}
                      cancelLongPress={cancelLongPress}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      cancelPeekTimer={cancelPeekTimer}
                    />
                  )
                })}
              </div>
            )}
          </div>
        )
      })}

      {peek &&
        createPortal(
          <div
            role="dialog"
            aria-label={
              peek.img.page != null
                ? `Anteprima pagina ${peek.img.page}`
                : `Anteprima ${peek.captionLabel}`
            }
            className="fixed inset-0 z-50 flex flex-col items-center justify-center p-4 bg-black/40 pointer-events-none animate-in fade-in zoom-in-95 duration-100"
          >
            <div className="flex flex-col items-center gap-2">
              <img
                src={peek.img.url}
                alt={peek.img.alt_text || peek.img.name}
                className="max-w-[min(90vw,1100px)] max-h-[80vh] object-contain rounded-lg shadow-2xl bg-background"
              />
              <div className="flex items-center gap-2 text-body text-white">
                <span>{peek.captionLabel}</span>
                <span>·</span>
                {peek.img.in_document && peek.unitText ? (
                  <b className="font-semibold text-white">{peek.unitText}</b>
                ) : (
                  <span>non usata</span>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
