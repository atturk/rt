import { Archive, CircleDot, Eye, EyeOff, FileText, FolderOpen, Image, Layers, LayoutGrid, ListTree, MapPin, Rows3, ScanEye, Sparkles, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router'

import { useArchiveSummary } from '@/api/archive'
import { api, unwrap, type Schemas } from '@/api/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEnrichment, useEnrichmentActions } from '@/api/enrichment'
import { useLesson, useLessonDocument } from '@/api/hooks'
import {
  copyMaterialPage,
  describeMedia,
  materialSourceId,
  deleteMedia,
  removeFromText,
  setImageCaption,
  useAddImages,
  useLessonImages,
  useRefreshImages,
  type LessonImage,
} from '@/api/images'
import { useSources } from '@/api/sources'
import { formatBytes } from '@/lib/jobs'
import { boardKey } from '@/components/board/boardMedia'
import { BoardPreview } from '@/components/board/BoardPreview'
import { ActionErrorAlert } from '@/components/jobs/ActionErrorAlert'
import { JobProgress } from '@/components/JobProgress'
import {
  ENRICHMENT_MEDIA_DRAG_EVENT,
  ENRICHMENT_MEDIA_DROP_EVENT,
} from '@/components/shell/globalFileDropUtils'
import { Alert } from '@/components/ui/alert'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { IconButton } from '@/components/ui/icon-button'
import { MenuButton } from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'
import { cn } from '@/lib/utils'
import { RT_SECTION_IMAGE_DRAG_TYPE } from '../imageSections'
import { IdeaRow } from '../IdeaRow'
import { lessonMediaLibrary, mediaViewerItems } from '../mediaLibrary'
import {
  EDITOR_ADD_IMAGE_TO_UNIT_EVENT,
  EDITOR_CURSOR_STATE_EVENT,
  EDITOR_MOVE_IMAGE_TO_UNIT_EVENT,
  EDITOR_REMOVE_IMAGE_FROM_UNIT_EVENT,
  EDITOR_REMOVE_IMAGE_OCCURRENCE_EVENT,
  EDITOR_REPLACE_IMAGE_EVENT,
  EDITOR_REQUEST_CURSOR_STATE_EVENT,
} from '../lessonImages'
import { MediaGallery } from './MediaGallery'
import { groupMediaImages, sectionTitlesFromMarkdown, unitsFromMarkdown, type MediaGrouping } from './mediaGalleryUtils'
import { MediaSelectionBar } from './MediaSelectionBar'
import { ImageInfoModal, type ImageInfoTarget } from '@/components/images/ImageInfoModal'
import { ImageCaptionDialog } from '@/components/images/ImageCaptionDialog'
import { DescribeHintDialog } from '@/components/images/DescribeHintDialog'
import { usePreference } from '@/lib/preferences'
import { useMarkEnrichmentPanelOpen } from '@/lib/enrichmentPanelOpen'

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.heic,.gif,application/pdf,image/*'

function findUnitForImage(imageName: string, markdown?: string): string | null {
  if (!markdown || !imageName) return null
  const clean = imageName.split('#')[0]
  const idx = markdown.indexOf(clean)
  if (idx === -1) return null
  const before = markdown.slice(0, idx)
  const matches = [...before.matchAll(/^###\s+(\S+)/gm)]
  if (matches.length > 0) {
    return matches[matches.length - 1][1]
  }
  return null
}

/** Solo le pagine che RT ha giudicato da studiare ma non ha saputo collocare: niente pagine
 * introduttive o fuori tema, che restano «non usate» (in un PDF di 200 pagine sarebbero centinaia). */
function isToPlace(img: LessonImage): boolean {
  return !img.in_document && Boolean(img.unplaced)
}

/** Porta l'editor sull'immagine (riferimento nel Markdown) o, se manca, sull'unità. */
function scrollToMedia(target: { imageName?: string | null; unitId?: string | null }) {
  window.dispatchEvent(new CustomEvent(EDITOR_SCROLL_EVENT, { detail: target }))
}

function LoadingSection({ label }: { label: string }) {
  return (
    <div role="status" className="flex min-h-16 items-center rounded-lg border bg-muted/30 px-3 text-meta text-muted-foreground">
      {label}
    </div>
  )
}

function ReadError({ label, retry, retrying }: { label: string; retry: () => void; retrying: boolean }) {
  return (
    <Alert tone="danger" className="flex min-h-16 flex-wrap items-center justify-between gap-2">
      <span>{label}</span>
      <Button variant="outline" size="sm" className="h-(--control-size) text-foreground" onClick={retry} disabled={retrying}>
        Riprova
      </Button>
    </Alert>
  )
}

export function EnrichmentPanel({ lessonId }: { lessonId?: number }) {
  const params = useParams()
  const id = lessonId ?? Number(params.lessonId)
  useMarkEnrichmentPanelOpen()

  const images = useLessonImages(id)
  const refreshImages = useRefreshImages(id)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [infoTarget, setInfoTarget] = useState<ImageInfoTarget | null>(null)
  const [captionImage, setCaptionImage] = useState<LessonImage | null>(null)
  const [describeHint, setDescribeHint] = useState(false)
  const [hideDescribeHint, setHideDescribeHint] = usePreference<boolean>('images.describe-hint', false)
  const classifier = useQuery({ queryKey: ['classifier-settings'], queryFn: () => unwrap(api.GET('/api/v1/settings/classifier')), staleTime: 60_000 })
  const decisionReader = classifier.data?.images_reader === 'decision' && (classifier.data.jobs?.images?.mode ?? 'manual') !== 'off'
  const enrichmentOff = classifier.data?.jobs?.enrichment?.mode === 'off'
  const lessonQuery = useLesson(id)
  const hasRewrite = lessonQuery.data ? (lessonQuery.data.phases ? lessonQuery.data.phases.rewrite === 'VALID' : true) : false
  const addImages = useAddImages(id)
  const docQuery = useLessonDocument(id)

  const enrichment = useEnrichment(id, { enabled: hasRewrite })
  const ideasQuery = lessonQuery.data === undefined ? lessonQuery : enrichment
  const ideasEnabled = hasRewrite || lessonQuery.data === undefined
  const ideasLoading = ideasEnabled && ideasQuery.isPending
  const ideasError = ideasEnabled && ideasQuery.isError
  const { analyze, generate, action, caption: elementCaption, refresh: refreshEnrichment } = useEnrichmentActions(id)

  const [openUpload, setOpenUpload] = useState(false)
  const [uploadFiles, setUploadFiles] = useState<File[]>([])
  const [draggingUpload, setDraggingUpload] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [activeJobId, setActiveJobId] = useState<string | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)
  const [mediaDragActive, setMediaDragActive] = useState(false)
  const [sectionDragActive, setSectionDragActive] = useState(false)
  const [selectedNames, setSelectedNames] = useState<Set<string>>(new Set())
  const [canInsertAtCursor, setCanInsertAtCursor] = useState(false)
  const [editorEditable, setEditorEditable] = useState(false)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [boardNotice, setBoardNotice] = useState<{ text: string; failed: boolean } | null>(null)
  useEffect(() => {
    if (!boardNotice) return
    const timer = setTimeout(() => setBoardNotice(null), 5000)
    return () => clearTimeout(timer)
  }, [boardNotice])
  const sourcesQuery = useSources(id)
  const archiveSummary = useArchiveSummary(lessonQuery.data?.materia)
  const [onlyUndescribed, setOnlyUndescribed] = useState(false)
  const [placementFilter, setPlacementFilter] = useState<'all' | 'placed' | 'unplaced' | 'unused'>('all')

  const [mediaView, setMediaView] = useState<'rows' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem('rt.media.view')
      return saved === 'grid' ? 'grid' : 'rows'
    } catch {
      return 'rows'
    }
  })

  const [mediaGrouping, setMediaGrouping] = useState<MediaGrouping>(() => {
    try {
      return localStorage.getItem('rt.media.grouping') === 'file' ? 'file' : 'section'
    } catch {
      return 'section'
    }
  })

  const toggleMediaGrouping = () => {
    setMediaGrouping((prev) => {
      const next = prev === 'section' ? 'file' : 'section'
      try {
        localStorage.setItem('rt.media.grouping', next)
      } catch {
        // Ignora errori di localStorage
      }
      return next
    })
  }

  const toggleMediaView = () => {
    setMediaView((prev) => {
      const next = prev === 'rows' ? 'grid' : 'rows'
      try {
        localStorage.setItem('rt.media.view', next)
      } catch {
        // Ignora errori di localStorage
      }
      return next
    })
  }

  const [autoPlaceMode, setAutoPlaceMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('rt-media-upload-mode')
      return saved !== 'pages_only'
    } catch {
      return true
    }
  })

  const toggleAutoPlaceMode = () => {
    setAutoPlaceMode((prev) => {
      const next = !prev
      try {
        localStorage.setItem('rt-media-upload-mode', next ? 'auto' : 'pages_only')
      } catch {
        // Ignora errori di localStorage
      }
      return next
    })
  }

  const fileInputRef = useRef<HTMLInputElement>(null)

  const closeUpload = () => {
    setOpenUpload(false)
    setUploadFiles([])
    setUploadError(null)
  }

  const removeUploadFile = (index: number) => {
    setUploadFiles((previous) => previous.filter((_, i) => i !== index))
  }

  const chooseUploadFiles = (files: File[]) => {
    const accepted = files.filter((file) => file.type.startsWith('image/') || file.type === 'application/pdf' ||
      ACCEPT.split(',').some((ext) => ext.startsWith('.') && file.name.toLowerCase().endsWith(ext)))
    const unsupported = files.find((file) => !accepted.includes(file))
    setUploadError(unsupported ? `Formato non supportato: ${unsupported.name}. Usa PDF o foto.` : null)
    setUploadFiles((previous) => [...previous, ...accepted])
  }

  useEffect(() => {
    const onMediaDrag = (e: Event) => {
      const custom = e as CustomEvent<{ active: boolean }>
      setMediaDragActive(Boolean(custom.detail?.active))
    }
    const onMediaDrop = (e: Event) => {
      const custom = e as CustomEvent<{ files: File[] }>
      if (custom.detail?.files?.length) {
        setOpenUpload(true)
        chooseUploadFiles(custom.detail.files)
      }
      setMediaDragActive(false)
    }
    const onCursorState = (e: Event) => {
      const custom = e as CustomEvent<{ hasCursor: boolean; editable?: boolean }>
      if (custom.detail !== undefined) {
        setCanInsertAtCursor(Boolean(custom.detail.hasCursor))
        setEditorEditable(Boolean(custom.detail.editable ?? custom.detail.hasCursor))
      }
    }
    const onMediaSelect = (e: Event) => {
      const custom = e as CustomEvent<{ name: string }>
      const name = custom.detail?.name
      if (!name) return
      const clean = name.split('#')[0]
      setSelectedNames(new Set([clean]))
    }
    const onDragEnd = () => setSectionDragActive(false)
    window.addEventListener('dragend', onDragEnd)
    window.addEventListener(ENRICHMENT_MEDIA_DRAG_EVENT, onMediaDrag)
    window.addEventListener(ENRICHMENT_MEDIA_DROP_EVENT, onMediaDrop)
    window.addEventListener(EDITOR_CURSOR_STATE_EVENT, onCursorState)
    window.addEventListener('rt-media-select', onMediaSelect)
    window.dispatchEvent(new CustomEvent(EDITOR_REQUEST_CURSOR_STATE_EVENT))
    return () => {
      window.removeEventListener('dragend', onDragEnd)
      window.removeEventListener(ENRICHMENT_MEDIA_DRAG_EVENT, onMediaDrag)
      window.removeEventListener(ENRICHMENT_MEDIA_DROP_EVENT, onMediaDrop)
      window.removeEventListener(EDITOR_CURSOR_STATE_EVENT, onCursorState)
      window.removeEventListener('rt-media-select', onMediaSelect)
    }
  }, [])

  if (!Number.isFinite(id)) return null

  const elements = enrichment.data?.elements ?? []
  const { images: mediaImages, enrichmentByName } = lessonMediaLibrary(id, images.data?.images ?? [], elements)
  const imageList: LessonImage[] = mediaImages.map((img) => {
    if (img.source === 'enrichment') return img
    const detected = findUnitForImage(img.name, docQuery.data?.markdown)
    const units = img.units && img.units.length > 0
      ? img.units
      : detected
        ? [detected]
        : (img.macro_ids ?? [])
    const inDoc = img.in_document || Boolean(detected)
    return {
      ...img,
      units,
      in_document: inDoc,
      unplaced: inDoc ? false : Boolean(img.unplaced),
      suggested_macro: inDoc ? null : (img.suggested_macro ?? null),
    }
  })

  const totalMedia = imageList.length
  const undescribedCount = imageList.filter((img) => !img.descritta).length
  const toPlaceCount = imageList.filter(isToPlace).length
  const filteredImages = imageList.filter((img) => {
    if (onlyUndescribed && img.descritta) return false
    if (placementFilter === 'placed' && !img.in_document) return false
    if (placementFilter === 'unplaced' && !isToPlace(img)) return false
    if (placementFilter === 'unused' && img.in_document) return false
    return true
  })
  const sectionTitles = sectionTitlesFromMarkdown(docQuery.data?.markdown)
  const docUnits = unitsFromMarkdown(docQuery.data?.markdown)
  // Stesso ordine della galleria: l'indice che la galleria passa al visore punta all'immagine giusta.
  const displayedImages = groupMediaImages(filteredImages, mediaGrouping, sectionTitles).flatMap((g) => g.images)
  const mediaLoading = images.isPending || ideasLoading
  const placementLabel =
    placementFilter === 'placed'
      ? 'Nel testo'
      : placementFilter === 'unplaced'
        ? 'Da collocare'
        : placementFilter === 'unused'
          ? 'Non nel testo'
          : 'Tutti'
  const undescribedSelected = imageList.filter((img) => selectedNames.has(img.name) && !img.descritta)
  const canDescribe = undescribedSelected.length > 0
  const hasUsedSelected = imageList.some((img) => selectedNames.has(img.name) && img.in_document)

  let summaryText = '\u00a0'
  if (archiveSummary.data) {
    const { file, da_continuare } = archiveSummary.data
    const filePart = `${file} file`
    const continuePart = da_continuare > 0 ? `${da_continuare} PDF da continuare` : ''
    summaryText = continuePart ? `${filePart} · ${continuePart}` : filePart
  }

  const handleDescribe = () => {
    if (decisionReader && !hideDescribeHint) setDescribeHint(true)
    else void describeSelected()
  }

  const handleInfo = () => {
    const selected = imageList.find((i) => selectedNames.has(i.name))
    if (!selected) return
    if (selected.source === 'enrichment') {
      const el = enrichmentByName.get(selected.name)
      if (el) return setInfoTarget({ enrichment: el })
    }
    if (selected.source?.startsWith('material:') && !selected.in_assets) {
      const [, sourceId, page] = selected.source.split(':')
      const sha = sourcesQuery.data?.sources.find((s) => s.id === sourceId)?.impronta
      if (sha) return setInfoTarget({ sha, page: selected.page ?? Number(page || 1) })
    }
    setInfoTarget({ lessonId: id, name: selected.name })
  }

  const captionSelected = selectedNames.size === 1 ? imageList.find((i) => selectedNames.has(i.name)) : undefined
  const saveCaption = async (image: LessonImage, caption: string) => {
    const element = enrichmentByName.get(image.name)
    if (element) {
      await elementCaption.mutateAsync({ element: element.id, caption })
    } else {
      // Con l'editor aperto il testo lo cambia l'editor, come per Togli ed Elimina.
      const saved = await setImageCaption(id, image.name, caption, !editorEditable)
      if (editorEditable) {
        window.dispatchEvent(new CustomEvent(EDITOR_REPLACE_IMAGE_EVENT, {
          detail: { originalName: saved.name, newName: saved.name, newAltText: saved.alt_text },
        }))
      }
    }
    setSelectedNames(new Set())
    void refreshImages()
  }

  const describeSelected = async () => {
    const names = undescribedSelected.map((img) => img.name)
    if (!names.length) return
    try {
      const res = await describeMedia(id, names)
      setSelectedNames(new Set())
      if (res?.job_id) {
        setActiveJobId(res.job_id)
      } else {
        void refreshImages()
      }
    } catch {
      // Lezione occupata
    }
  }

  const handleCropNavigation = () => {
    const selected = imageList.find((i) => selectedNames.has(i.name))
    if (!selected) return
    let fileSha = ''
    let pageNumber = 1
    if (selected.source?.startsWith('material:')) {
      const parts = selected.source.split(':')
      const sourceId = parts[1]
      const src = sourcesQuery.data?.sources.find((s) => s.id === sourceId)
      fileSha = src?.impronta || ''
      pageNumber = selected.page ?? (parts[2] ? Number(parts[2]) : 1)
    } else if (selected.source?.startsWith('archive:')) {
      const parts = selected.source.split(':')
      fileSha = parts[1] || ''
      pageNumber = Number(parts[2]) || selected.page || 1
    } else {
      fileSha = selected.crop_of || selected.name.replace(/\.[^.]+$/, '')
      pageNumber = 1
    }
    navigate(`/archivio?da=${id}&file=${fileSha}&pagina=${pageNumber}&ritaglia=1`)
  }

  const handleOpenViewer = (flatIndex: number) => {
    const viewerImages = mediaViewerItems(id, displayedImages, enrichmentByName, enrichment.data?.units)
    window.dispatchEvent(
      new CustomEvent('rt-image-viewer-open', {
        detail: { images: viewerImages, index: flatIndex },
      }),
    )
  }

  const selectedEnrichment = Array.from(selectedNames).map((n) => enrichmentByName.get(n)).filter((el) => el !== undefined)
  // Un elemento dell'arricchimento torna nel testo al suo posto (in fondo all'unità).
  const restoreEnrichment = async () => {
    for (const el of selectedEnrichment) {
      if (el.status === 'dismissed') await action.mutateAsync({ element: el.id, action: 'restore' }).catch(() => undefined)
    }
  }

  const handleInsertAtCursor = async () => {
    await restoreEnrichment()
    const selected = imageList.filter((i) => selectedNames.has(i.name) && !enrichmentByName.has(i.name))
    if (!selected.length) {
      setSelectedNames(new Set())
      return
    }
    const items: Array<{ path: string; alt_text: string }> = []
    for (const img of selected) {
      if (!img.in_assets) {
        const sourceId = materialSourceId(img.source)
        if (!sourceId || img.page == null) continue
        try {
          const copied = await copyMaterialPage(id, sourceId, img.page)
          items.push({ path: copied.path, alt_text: copied.alt_text })
        } catch {
          // Pagina non copiata (job in corso): niente riferimento rotto nel testo.
        }
      } else {
        items.push({
          path: img.url.includes('/assets/images/')
            ? `assets/images/${img.url.split('/assets/images/').pop()}`
            : `assets/images/${img.name}`,
          alt_text: img.alt_text || img.name,
        })
      }
    }
    window.dispatchEvent(
      new CustomEvent('rt-editor-insert-images', { detail: { items } }),
    )
    setSelectedNames(new Set())
    void refreshImages()
  }

  const handleBoard = async () => {
    const items = imageList.filter((i) => selectedNames.has(i.name) && i.url)
      .map((i) => ({ key: i.name, url: i.url, label: i.caption || i.slide_title || i.alt_text || i.name, unit: i.units?.[0] }))
    setSelectedNames(new Set())
    try {
      const { addToClosedBoard } = await import('@/components/board/images')
      const { added, failed } = await addToClosedBoard(id, items)
      setBoardNotice({ failed: failed > 0, text: [
        added ? (added === 1 ? 'Immagine aggiunta alla lavagna.' : `${added} immagini aggiunte alla lavagna.`) : '',
        failed ? (failed === 1 ? 'Un\'immagine non si legge.' : `${failed} immagini non si leggono.`) : '',
      ].filter(Boolean).join(' ') })
    } catch {
      setBoardNotice({ failed: true, text: 'Immagini non aggiunte alla lavagna: riprova.' })
    }
    void queryClient.invalidateQueries({ queryKey: boardKey(id) })
  }

  const handleAutoPlace = () => {
    if (selectedNames.size === 0) return
    void restoreEnrichment()
    const names = Array.from(selectedNames).filter((n) => !enrichmentByName.has(n))
    if (!names.length) {
      setSelectedNames(new Set())
      return
    }
    addImages.mutate(
      { selected_images: names },
      {
        onSuccess: (res) => {
          setSelectedNames(new Set())
          if (res?.job_id) setActiveJobId(res.job_id)
        },
      },
    )
  }

  // Le pagine dei materiali (non copiate o copiate) si tolgono togliendo la fonte.
  const canDelete = imageList.some((img) => selectedNames.has(img.name) && img.in_assets && !img.source?.startsWith('material:'))

  const handleMoveImageToUnit = (img: LessonImage, fromUnit: string, toUnit: string) => {
    window.dispatchEvent(
      new CustomEvent(EDITOR_MOVE_IMAGE_TO_UNIT_EVENT, {
        detail: { name: img.name, fromUnit, toUnit },
      }),
    )
  }

  const handleAddImageToUnit = async (img: LessonImage, toUnit: string) => {
    if (!img.in_assets) {
      const sourceId = materialSourceId(img.source)
      if (!sourceId || img.page == null) return
      try {
        const copied = await copyMaterialPage(id, sourceId, img.page)
        window.dispatchEvent(
          new CustomEvent(EDITOR_ADD_IMAGE_TO_UNIT_EVENT, {
            detail: { name: copied.name, toUnit, alt_text: copied.alt_text },
          }),
        )
        void refreshImages()
      } catch {
        // Pagina non copiata (job in corso): niente riferimento rotto nel testo.
      }
      return
    }
    window.dispatchEvent(
      new CustomEvent(EDITOR_ADD_IMAGE_TO_UNIT_EVENT, {
        detail: { name: img.name, toUnit, alt_text: img.alt_text || img.name },
      }),
    )
  }

  const handleRemoveImageFromUnit = (img: LessonImage, fromUnit: string) => {
    window.dispatchEvent(
      new CustomEvent(EDITOR_REMOVE_IMAGE_FROM_UNIT_EVENT, {
        detail: { name: img.name, fromUnit },
      }),
    )
  }

  const handleRemoveFromText = async () => {
    for (const el of selectedEnrichment) {
      if (el.status !== 'dismissed') await action.mutateAsync({ element: el.id, action: 'dismiss' }).catch(() => undefined)
    }
    const selected = imageList.filter((i) => selectedNames.has(i.name) && !enrichmentByName.has(i.name))
    const names = selected.map((s) => s.name)
    if (!names.length) {
      setSelectedNames(new Set())
      return
    }
    if (canInsertAtCursor) {
      // Editor aperto: il testo lo cambia l'editor e il salvataggio aggiorna il posizionamento.
      window.dispatchEvent(
        new CustomEvent('rt-editor-remove-images', { detail: { imageNames: names } }),
      )
    } else {
      try {
        await removeFromText(id, names)
      } catch {
        // Lezione occupata o in modifica altrove: il testo resta com'era.
      }
    }
    setSelectedNames(new Set())
    void refreshImages()
  }

  const handleDelete = async () => {
    setConfirmDelete(false)
    for (const el of selectedEnrichment) {
      await action.mutateAsync({ element: el.id, action: 'delete' }).catch(() => undefined)
    }
    const names = imageList
      .filter((i) => selectedNames.has(i.name) && !enrichmentByName.has(i.name) && i.in_assets && !i.source?.startsWith('material:'))
      .map((i) => i.name)
    if (names.length) {
      try {
        if (canInsertAtCursor) {
          // Editor aperto: il testo lo cambia l'editor, il server toglie posizionamento e file.
          window.dispatchEvent(new CustomEvent('rt-editor-remove-images', { detail: { imageNames: names } }))
          await deleteMedia(id, names, false)
        } else {
          await deleteMedia(id, names)
        }
      } catch {
        // Lezione occupata: i media restano.
      }
    }
    setSelectedNames(new Set())
    void refreshImages()
  }

  const visibleIdeas = elements.filter(
    (e) =>
      e.status !== 'ready' &&
      !e.asset_image &&
      e.status !== 'suppressed' &&
      (showIgnored ? true : e.status !== 'dismissed'),
  )
  const ignoredCount = elements.filter(
    (e) => e.status === 'dismissed' && !e.asset_image,
  ).length

  const handleUploadSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!uploadFiles.length) return
    addImages.mutate(
      { files: uploadFiles, pages_only: !autoPlaceMode },
      {
        onSuccess: (res) => {
          setUploadFiles([])
          setOpenUpload(false)
          if (res?.job_id) setActiveJobId(res.job_id)
        },
      },
    )
  }

  return (
    <div
      className="relative flex flex-col gap-4 text-body"
      data-testid="enrichment-panel"
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes(RT_SECTION_IMAGE_DRAG_TYPE)) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          if (!sectionDragActive) setSectionDragActive(true)
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setSectionDragActive(false)
      }}
      onDrop={(e) => {
        if (e.dataTransfer?.types.includes(RT_SECTION_IMAGE_DRAG_TYPE)) {
          e.preventDefault()
          e.stopPropagation()
          const raw = e.dataTransfer.getData(RT_SECTION_IMAGE_DRAG_TYPE)
          if (raw) {
            try {
              const item = JSON.parse(raw)
              window.dispatchEvent(
                new CustomEvent(EDITOR_REMOVE_IMAGE_OCCURRENCE_EVENT, { detail: item }),
              )
            } catch {
              // Ignore
            }
          }
          setSectionDragActive(false)
        }
      }}
    >
      {sectionDragActive && (
        <div
          className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-primary/10 p-5 text-center font-semibold text-foreground pointer-events-none select-none animate-in fade-in duration-150"
          data-testid="enrichment-remove-veil"
          role="status"
          aria-live="polite"
        >
          <X className="size-8 text-primary" aria-hidden />
          <p>Rilascia per togliere dall'unità</p>
        </div>
      )}
      {mediaDragActive && (
        <div
          className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary bg-primary/10 p-5 text-center font-semibold text-foreground pointer-events-none select-none animate-in fade-in duration-150"
          data-testid="enrichment-drop-veil"
          role="status"
          aria-live="polite"
        >
          <Upload className="size-8 text-primary" aria-hidden />
          <p>Rilascia per aggiungere ai media della lezione</p>
        </div>
      )}

      <BoardPreview lessonId={id} />
      {boardNotice && <Alert tone={boardNotice.failed ? 'danger' : 'neutral'}>{boardNotice.text}</Alert>}

      {/* Pulsante Archivio */}
      <Button
        variant="outline"
        className="h-auto w-full min-w-0 justify-start gap-3 overflow-hidden py-3"
        onClick={() => navigate(`/archivio?da=${id}`)}
        data-testid="open-archive-button"
      >
        <Archive size={18} className="shrink-0" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col items-start">
          <span className="max-w-full truncate text-body font-medium">Archivio</span>
          <span className="max-w-full text-meta text-muted-foreground truncate">
            {summaryText}
          </span>
        </span>
      </Button>

      {/* Sezione Media della lezione */}
      <div className="flex flex-col gap-2">
        <h3 className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">
          Media della lezione {totalMedia > 0 || (!mediaLoading && !images.isError && !ideasError) ? `· ${totalMedia}` : ''}
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-0.5">
            <IconButton
              label="Tutti"
              icon={LayoutGrid}
              active={!onlyUndescribed && placementFilter === 'all'}
              data-testid="filter-all"
              onClick={() => {
                setOnlyUndescribed(false)
                setPlacementFilter('all')
              }}
            />
            <IconButton
              label={undescribedCount > 0 ? `Da descrivere (${undescribedCount})` : 'Da descrivere'}
              icon={CircleDot}
              active={onlyUndescribed}
              data-testid="filter-undescribed"
              badge={
                undescribedCount > 0 ? (
                  <span
                    className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning px-1 text-[9px] font-bold text-background"
                    data-testid="undescribed-count"
                  >
                    {undescribedCount}
                  </span>
                ) : null
              }
              onClick={() => setOnlyUndescribed((prev) => !prev)}
            />
            <MenuButton
              label={`Mostra: ${placementLabel}`}
              icon={MapPin}
              active={placementFilter !== 'all'}
              testId="filter-placement"
              badge={
                toPlaceCount > 0 ? (
                  <span
                    className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning px-1 text-[9px] font-bold text-background"
                    data-testid="unplaced-count"
                  >
                    {toPlaceCount}
                  </span>
                ) : null
              }
              sections={[
                {
                  label: 'Collocazione',
                  items: [
                    {
                      label: 'Tutti',
                      checked: placementFilter === 'all',
                      testId: 'filter-placement-all',
                      onSelect: () => setPlacementFilter('all'),
                    },
                    {
                      label: 'Nel testo',
                      checked: placementFilter === 'placed',
                      testId: 'filter-placement-placed',
                      onSelect: () => setPlacementFilter('placed'),
                    },
                    {
                      label: 'Da collocare',
                      checked: placementFilter === 'unplaced',
                      testId: 'filter-placement-unplaced',
                      onSelect: () => setPlacementFilter('unplaced'),
                    },
                    {
                      label: 'Non nel testo',
                      checked: placementFilter === 'unused',
                      testId: 'filter-placement-unused',
                      onSelect: () => setPlacementFilter('unused'),
                    },
                  ],
                },
              ]}
            />
          </div>
          <div className="flex items-center gap-1">
            <IconButton
              label={mediaGrouping === 'section' ? 'Raggruppa per file' : 'Raggruppa per sezione della lezione'}
              icon={mediaGrouping === 'section' ? FolderOpen : ListTree}
              data-testid="toggle-media-grouping"
              onClick={toggleMediaGrouping}
            />
            <IconButton
              label={mediaView === 'rows' ? 'Vista a griglia' : 'Una pagina per riga'}
              icon={mediaView === 'rows' ? LayoutGrid : Rows3}
              onClick={toggleMediaView}
            />
            <IconButton
              label="Aggiungi immagini (PDF o foto)"
              icon={Upload}
              active={openUpload}
              onClick={() => {
                if (openUpload) {
                  closeUpload()
                } else {
                  setOpenUpload(true)
                }
              }}
            />
          </div>
        </div>

        {placementFilter === 'unplaced' && displayedImages.length > 0 && (
          <p className="text-meta text-muted-foreground" data-testid="unplaced-helper">
            RT non era abbastanza sicuro di dove metterle: trascinale nel punto giusto del testo.
          </p>
        )}

        {/* Scheda Aggiungi immagini */}
        {openUpload && (
          <Card
            data-file-drop-target
            data-testid="enrichment-upload"
            className={cn('relative flex flex-col gap-2.5 p-3 overflow-hidden', draggingUpload && 'border-foreground bg-muted')}
            onDragOver={(event) => {
              if (!Array.from(event.dataTransfer.types).includes('Files')) return
              event.preventDefault()
              setDraggingUpload(true)
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingUpload(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDraggingUpload(false)
              chooseUploadFiles(Array.from(event.dataTransfer.files))
            }}
          >
            {draggingUpload && (
              <div
                className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-primary bg-primary/10 p-6 text-center font-medium text-foreground pointer-events-none"
                data-testid="enrichment-upload-drop-zone"
              >
                <ScanEye className="size-8 text-primary" aria-hidden />
                <span>Analizza e aggiungi</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-body font-semibold">Aggiungi PDF o foto</span>
              <IconButton label="Chiudi" icon={X} className="size-6" onClick={closeUpload} />
            </div>
            <form onSubmit={handleUploadSubmit} className="flex flex-col gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                hidden
                multiple
                accept={ACCEPT}
                aria-label="PDF o foto"
                onChange={(e) => {
                  chooseUploadFiles(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="size-4" aria-hidden />
                  {uploadFiles.length === 0 ? 'Scegli file' : 'Aggiungi altri'}
                </Button>
                {uploadFiles.length === 0 && (
                  <span className="text-meta text-muted-foreground">oppure trascinali qui</span>
                )}
              </div>
              {uploadFiles.length > 0 && (
                <ul aria-label="File scelti" className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                  {uploadFiles.map((file, index) => {
                    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
                    return (
                      <li
                        key={`${file.name}-${index}`}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-2 py-1 text-meta"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isPdf ? (
                            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                          ) : (
                            <Image className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                          )}
                          <Tooltip content={<span className="wrap-anywhere">{file.name}</span>}>
                            {trigger => <span {...trigger} className="truncate">{file.name}</span>}
                          </Tooltip>
                          <span className="shrink-0 text-muted-foreground">
                            {formatBytes(file.size)}
                          </span>
                        </div>
                        <IconButton
                          label={`Rimuovi ${file.name}`}
                          icon={X}
                          className="size-6 shrink-0"
                          onClick={() => removeUploadFile(index)}
                        />
                      </li>
                    )
                  })}
                </ul>
              )}
              {uploadError && <Alert tone="danger">{uploadError}</Alert>}
              <div className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-muted/30 p-2">
                <Tooltip
                  content={autoPlaceMode ? 'Clic per tenere solo le pagine' : 'Clic per collocarle in automatico'}
                  side="top"
                >
                  {(trigger) => (
                    <button
                      type="button"
                      aria-pressed={autoPlaceMode}
                      aria-label={
                        autoPlaceMode
                          ? 'Collocazione automatica: clic per tenere solo le pagine'
                          : 'Solo pagine: clic per collocarle in automatico'
                      }
                      className={cn(
                        'flex size-8 shrink-0 items-center justify-center rounded-md border transition-colors cursor-pointer',
                        autoPlaceMode
                          ? 'border-accent/40 bg-accent/15 text-accent-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground',
                      )}
                      {...trigger}
                      onClick={toggleAutoPlaceMode}
                    >
                      {autoPlaceMode ? (
                        <Sparkles className="size-4" aria-hidden />
                      ) : (
                        <Layers className="size-4" aria-hidden />
                      )}
                    </button>
                  )}
                </Tooltip>
                <p className="text-meta text-muted-foreground leading-snug">
                  {autoPlaceMode
                    ? 'Le pagine vengono descritte e collocate in automatico nelle sottounità.'
                    : 'Le pagine restano nei media: le inserisci tu, o le fai collocare dopo.'}
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button size="sm" variant="ghost" type="button" onClick={closeUpload}>
                  Annulla
                </Button>
                <Button size="sm" variant="default" type="submit" disabled={!uploadFiles.length || addImages.isPending}>
                  Carica {uploadFiles.length > 0 ? `(${uploadFiles.length})` : ''}
                </Button>
              </div>
            </form>
          </Card>
        )}

        {addImages.isError && <ActionErrorAlert error={addImages.error} onDismiss={addImages.reset} />}
        {activeJobId && (
          <JobProgress
            jobId={activeJobId}
            label="Integrazione immagini"
            onFinished={() => {
              setActiveJobId(null)
              void refreshImages()
            }}
          />
        )}

        {images.isError && (
          <ReadError label="Impossibile caricare le immagini." retry={() => void images.refetch()} retrying={images.isFetching} />
        )}
        {mediaLoading && !images.isError && displayedImages.length === 0 && (
          <LoadingSection label="Caricamento dei media…" />
        )}

        {/* Griglia della Galleria */}
        {displayedImages.length > 0 && (
          <MediaGallery
            lessonId={id}
            images={displayedImages}
            selectedNames={selectedNames}
            view={mediaView}
            grouping={mediaGrouping}
            sectionTitles={sectionTitles}
            units={docUnits}
            editable={editorEditable}
            onToggleSelect={(name) =>
              setSelectedNames((prev) => {
                const next = new Set(prev)
                if (next.has(name)) next.delete(name)
                else next.add(name)
                return next
              })
            }
            onSelectRange={(names) =>
              setSelectedNames((prev) => new Set([...prev, ...names]))
            }
            onSelectGroup={(groupImages) => {
              const allIn =
                groupImages.length > 0 &&
                groupImages.every((i) => selectedNames.has(i.name))
              setSelectedNames((prev) => {
                const next = new Set(prev)
                for (const i of groupImages) {
                  if (allIn) next.delete(i.name)
                  else next.add(i.name)
                }
                return next
              })
            }}
            onSelectAll={() => setSelectedNames(new Set(displayedImages.map((i) => i.name)))}
            onClearSelection={() => setSelectedNames(new Set())}
            onOpenViewer={handleOpenViewer}
            onScrollToMedia={scrollToMedia}
            onMoveImageToUnit={handleMoveImageToUnit}
            onAddImageToUnit={(img, toUnit) => void handleAddImageToUnit(img, toUnit)}
            onRemoveImageFromUnit={handleRemoveImageFromUnit}
          />
        )}

        {displayedImages.length === 0 && !mediaLoading && !images.isError && !ideasError && (
          <p className="py-2 text-center text-meta text-muted-foreground">
            {totalMedia === 0
              ? 'Nessun media presente nella lezione.'
              : onlyUndescribed && placementFilter === 'all'
                ? 'Tutte le immagini sono descritte.'
                : placementFilter === 'unplaced' && !onlyUndescribed
                  ? 'Nessun materiale da collocare.'
                  : placementFilter === 'placed' && !onlyUndescribed
                    ? 'Nessun media nel testo.'
                    : placementFilter === 'unused' && !onlyUndescribed
                      ? 'Tutti i media sono nel testo.'
                    : 'Nessun media corrisponde ai filtri.'}
          </p>
        )}

        <MediaSelectionBar
          selectedCount={selectedNames.size}
          canDescribe={canDescribe}
          canInsertAtCursor={canInsertAtCursor}
          hasUsedSelected={hasUsedSelected}
          canDelete={canDelete}
          onDescribe={handleDescribe}
          onAutoPlace={handleAutoPlace}
          onInsertAtCursor={handleInsertAtCursor}
          onCrop={handleCropNavigation}
          onRemoveFromText={handleRemoveFromText}
          onDelete={() => setConfirmDelete(true)}
          onInfo={handleInfo}
          canCaption={Boolean(captionSelected?.url)}
          onCaption={() => setCaptionImage(captionSelected ?? null)}
          onBoard={() => void handleBoard()}
          onSelectAll={() => setSelectedNames(new Set(imageList.map((i) => i.name)))}
          onClearSelection={() => setSelectedNames(new Set())}
        />
        <ImageInfoModal target={infoTarget} onClose={() => setInfoTarget(null)} />
        <ImageCaptionDialog image={captionImage} onClose={() => setCaptionImage(null)} onSave={(caption) => saveCaption(captionImage!, caption)} />
        <DescribeHintDialog open={describeHint} onCancel={() => setDescribeHint(false)}
          onConfirm={(hide) => { setDescribeHint(false); if (hide) setHideDescribeHint(true); void describeSelected() }} />
        <ConfirmDialog
          open={confirmDelete}
          title="Eliminare dalla lezione?"
          confirmLabel="Elimina"
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmDelete(false)}
        >
          Spariscono dal testo e dalla lezione.
        </ConfirmDialog>
      </div>

      <hr className="border-border" />

      {/* Sezione Idee per la lezione */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-meta font-semibold uppercase tracking-wider text-muted-foreground">
            Idee per la lezione
          </h3>
          <div className="flex items-center gap-1">
            {ignoredCount > 0 && (
              <IconButton
                label={
                  showIgnored
                    ? `Nascondi le ${ignoredCount} ignorate`
                    : `Mostra le ${ignoredCount} ignorate`
                }
                icon={showIgnored ? EyeOff : Eye}
                active={showIgnored}
                onClick={() => setShowIgnored((prev) => !prev)}
              />
            )}
            <IconButton
              label="Analizza la lezione"
              icon={Sparkles}
              disabled={analyze.isPending || !hasRewrite}
              unavailable={
                enrichmentOff ? 'Accendi il Classificatore Arricchimento in Impostazioni › Lavorazione'
                  : !hasRewrite && lessonQuery.data ? 'Rielabora la lezione per trovare idee.'
                    : null
              }
              onClick={() => analyze.mutate()}
            />
          </div>
        </div>

        {analyze.isError && <ActionErrorAlert error={analyze.error} onDismiss={analyze.reset} />}
        {analyze.data && (
          <JobProgress jobId={analyze.data.job_id} label="Analisi delle idee" onFinished={refreshEnrichment} />
        )}

        {ideasError && (
          <ReadError label="Impossibile caricare le idee." retry={() => void ideasQuery.refetch()} retrying={ideasQuery.isFetching} />
        )}
        {ideasLoading && <LoadingSection label="Caricamento delle idee…" />}

        {visibleIdeas.length > 0 && (
          <ul className="flex flex-col gap-0.5" aria-label="Elenco idee">
            {visibleIdeas.map((e: Schemas['Element']) => (
              <li key={e.id}>
                <IdeaRow
                  element={e}
                  generatePending={generate.isPending}
                  actionPending={action.isPending}
                  onGenerate={(elementId) => generate.mutate({ element_id: elementId })}
                  onDismiss={(elementId) => action.mutate({ element: elementId, action: 'dismiss' })}
                  onRestore={(elementId) => action.mutate({ element: elementId, action: 'restore' })}
                />
              </li>
            ))}
          </ul>
        )}

        {visibleIdeas.length === 0 && !ideasLoading && !ideasError && (
          <p className="py-2 text-center text-meta text-muted-foreground">
            {!hasRewrite ? 'Rielabora la lezione per trovare idee.'
              : !showIgnored && ignoredCount > 0 ? 'Nessuna idea da generare. Mostra le idee ignorate.'
                : enrichmentOff || analyze.isPending || analyze.data ? 'Nessuna idea.'
                  : 'Nessuna idea. Analizza la lezione per trovare spunti.'}
          </p>
        )}
      </div>
    </div>
  )
}
