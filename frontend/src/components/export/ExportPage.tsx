import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import { api, errorMessage, unwrap } from '@/api/client'
import { useLessons } from '@/api/hooks'
import { preloadPages, usePdfPreview, type PdfPreview } from '@/api/pdfPreview'
import { RecentExportsButton } from '@/components/lessons/RecentExportsButton'
import { PageHeader } from '@/components/shell/PageHeader'
import { PanelRow, PanelSection, PanelSwitch, ScreenSettingsButton } from '@/components/shell/ScreenSettings'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { SlideToggle } from '@/components/ui/slide-toggle'
import { Switch } from '@/components/ui/switch'
import { lessonTitle, type Lesson } from '@/lib/format'
import { fetchExport } from '@/lib/fileExport'
import { exportLessonsMultiple, FILE_TYPES, READY_LABELS, trackFileExport, type ExportFormat } from '@/lib/fileStatus'
import { PDF_DEFAULTS, PDF_DEFAULTS_PREFERENCE, PDF_OPTIONS_PREFERENCE, PDF_QR_PREFERENCE, pdfImagesPreference, pdfOptions, type PdfImages, type PdfOptions } from '@/lib/pdfOptions'
import { useIsPhone } from '@/lib/phone'
import { PREFERENCES_KEY, usePreference, useSliderPreference } from '@/lib/preferences'
import { useScreenPanel } from '@/lib/screenPanel'

import { ExportLessonList, LessonNotReady } from './ExportLessons'
import { PdfPaper } from './PdfPaper'
import { PdfSettings } from './PdfSettings'
import { hasFinal, usePrepareLessons } from './prepareLessons'

const FORMATS: readonly { value: ExportFormat; label: string; save: string; many: string; url: string }[] = [
  { value: 'pdf', label: 'PDF', save: 'Esporta PDF', many: 'Esporta i PDF', url: 'format=pdf' },
  { value: 'zip', label: 'Lezione .rt', save: 'Esporta la lezione', many: 'Esporta le lezioni', url: 'format=zip&scope=all' },
  { value: 'sources', label: 'Fonti', save: 'Esporta le fonti', many: 'Esporta le fonti', url: 'format=zip&scope=sources' },
  { value: 'markdown', label: 'Markdown', save: 'Esporta Markdown', many: 'Esporta i Markdown', url: 'format=markdown' },
]
const BUSY: Record<ExportFormat, string> = { pdf: 'Preparo il PDF…', zip: 'Preparo la lezione…', sources: 'Preparo le fonti…', markdown: 'Preparo il Markdown…' }

const same = (a: PdfOptions, b: PdfOptions) => (Object.keys(PDF_DEFAULTS) as (keyof PdfOptions)[]).every((key) => a[key] === b[key])

/** Un solo posto per esportare: PDF con anteprima, lezioni .rt, fonti e Markdown, di una o più lezioni. */
export function ExportPage() {
  const [params] = useSearchParams()
  const lessons = useLessons()
  const ids = useMemo(() => [...new Set((params.get('lezioni') ?? '').split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0))], [params])
  const chosen = ids.flatMap((id) => lessons.data?.find((lesson) => lesson.id === id) ?? [])
  if (chosen.length) return <ExportScreen key={ids.join()} lessons={chosen} />
  return (
    <div className="flex flex-1 flex-col">
      <PageHeader title="Esporta" back={{ to: '/', label: 'Lezioni' }} />
      <div className="p-5">
        {lessons.isError ? <Alert tone="danger">{errorMessage(lessons.error)}</Alert>
          : lessons.data ? <Alert>Le lezioni da esportare non ci sono più.</Alert>
            : <LoaderCircle className="mx-auto mt-10 size-6 animate-spin text-muted-foreground" aria-label="Carico le lezioni" />}
      </div>
    </div>
  )
}

function ExportScreen({ lessons }: { lessons: Lesson[] }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const phone = useIsPhone()
  const [params, setParams] = useSearchParams()
  const [panelOpen, setPanelOpen] = useScreenPanel()
  const multi = lessons.length > 1
  const format = FORMATS.find((f) => f.value === params.get('tipo'))?.value ?? 'pdf'
  const spec = FORMATS.find((f) => f.value === format)!
  const needsFinal = format === 'pdf' || format === 'markdown'

  const [index, setIndex] = useState(0)
  const lesson = lessons[Math.min(index, lessons.length - 1)]
  const [done, setDone] = useState<ReadonlySet<string>>(new Set())
  const saved = useMemo(() => new Set(lessons.filter((l) => done.has(`${format}:${l.id}`)).map((l) => l.id)), [lessons, done, format])
  const [merge, setMerge] = usePreference('export.pdf-unico', false)
  const merging = multi && merge
  const [exporting, setExporting] = useState(false)
  const [study, setStudy] = usePreference('export.study', true)
  const preparation = usePrepareLessons()
  const [preview, setPreview] = useState<{ lesson: number; value: PdfPreview } | null>(null)
  const onPreview = useCallback((value: PdfPreview) => setPreview({ lesson: lesson.id, value }), [lesson.id])

  // Il pannello del PDF si vede da subito, come nell'anteprima di stampa; sul telefono coprirebbe il foglio.
  const openedOnce = useRef(false)
  useEffect(() => {
    if (openedOnce.current) return
    openedOnce.current = true
    if (!phone) setPanelOpen(true)
  }, [phone, setPanelOpen])

  const [savedDefaults, setDefaults] = usePreference<Partial<PdfOptions> | null>(PDF_DEFAULTS_PREFERENCE, null)
  const defaults = pdfOptions(savedDefaults)
  const [savedOptions, setOptions] = useSliderPreference<Partial<PdfOptions> | null>(PDF_OPTIONS_PREFERENCE, null)
  const options = pdfOptions(savedOptions ?? defaults)
  const [savedImages, setImages] = usePreference<PdfImages | null>(pdfImagesPreference(lesson.id), null)
  const images = savedImages ?? {}
  const current = useRef({ options, images })
  useLayoutEffect(() => { current.current = { options, images } })
  const changeOptions = (change: Partial<PdfOptions>) => {
    current.current.options = { ...current.current.options, ...change }
    setOptions(current.current.options)
  }
  const changeImages = (next: PdfImages) => setImages(Object.keys(next).length ? next : undefined as never)

  const ready = lessons.filter(hasFinal)
  const exportable = needsFinal ? ready : lessons
  const left = lessons.filter((l) => !saved.has(l.id))
  const leftReady = left.filter(hasFinal)
  const mark = (targets: readonly Lesson[]) => setDone((old) => new Set([...old, ...targets.map((l) => `${format}:${l.id}`)]))

  /** Il PDF lo crea il computer leggendo le scelte salvate: devono arrivare prima della richiesta. */
  const storeChoices = async () => {
    const put = (name: string, value: unknown) => unwrap(api.PUT('/api/v1/preferences/{name}', { params: { path: { name } }, body: value as never }))
    await put(PDF_OPTIONS_PREFERENCE, current.current.options)
    if (Object.keys(current.current.images).length) await put(pdfImagesPreference(lesson.id), current.current.images)
    void client.invalidateQueries({ queryKey: PREFERENCES_KEY })
  }

  const exportOne = async (target: Lesson, direct: boolean) => {
    const url = `/api/v1/lessons/${target.id}/export?${spec.url}${format === 'zip' && study ? '&study=1' : ''}`
    const file = await trackFileExport((signal) => fetchExport(url, { signal }), {
      busyMessage: BUSY[format], doneLabel: READY_LABELS[format], fileType: FILE_TYPES[format], url, shareTitle: lessonTitle(target), direct,
    })
    if (file && multi) mark([target])
  }

  const run = async (work: () => Promise<void>) => {
    setExporting(true)
    try { await work() } finally { setExporting(false) }
  }

  const saveCurrent = () => run(async () => {
    if (format === 'pdf') await storeChoices()
    // Sul telefono e sul tablet il file si salva solo da un tocco: resta il popup «Salva / Condividi».
    const direct = multi && !window.matchMedia('(pointer: coarse)').matches
    if (multi) {
      const after = [...lessons.slice(index + 1), ...lessons.slice(0, index)]
      const next = after.find((l) => !saved.has(l.id))
      // Il PDF si prepara mentre si guarda già la lezione dopo.
      if (next) setIndex(lessons.indexOf(next))
    }
    await exportOne(lesson, direct)
  })

  const exportMany = (targets: Lesson[], quick: boolean) => run(async () => {
    if (format === 'pdf' && !quick) await storeChoices()
    const finished = await exportLessonsMultiple({
      ids: targets.map((l) => l.id), format, name: 'Lezioni selezionate',
      study: format === 'zip' && study, defaults: quick, merge: format === 'pdf' && merging,
    })
    if (finished) mark(targets.filter((l) => !needsFinal || hasFinal(l)))
  })

  const back = () => {
    if ((window.history.state as { idx?: number } | null)?.idx) void navigate(-1)
    else void navigate(multi ? '/' : `/lezioni/${lesson.id}`)
  }

  const changeFormat = (next: ExportFormat) => setParams((old) => {
    const query = new URLSearchParams(old)
    if (next === 'pdf') query.delete('tipo')
    else query.set('tipo', next)
    return query
  }, { replace: true })

  const isDefault = same(options, defaults)
  const reset = () => {
    const next = isDefault ? PDF_DEFAULTS : defaults
    if (isDefault) setDefaults(undefined)
    setOptions(next)
    changeImages({})
  }

  // Il popup del file pronto sta sopra la barra delle azioni.
  const dock = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = dock.current
    if (!el) return
    const root = document.documentElement
    const apply = () => root.style.setProperty('--rt-bottom-dock', `${Math.ceil(el.offsetHeight)}px`)
    apply()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply)
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      root.style.removeProperty('--rt-bottom-dock')
    }
  }, [])

  const list = <ExportLessonList lessons={lessons} needsFinal={needsFinal} saved={saved} preparation={preparation}
    current={format === 'pdf' ? lesson.id : undefined} onSelect={format === 'pdf' ? setIndex : undefined} />
  const nothing = exportable.length === 0 ? 'Nessuna lezione ha il documento finale' : undefined

  let primary: ReactNode
  let quick: ReactNode = null
  if (format === 'pdf' && multi) {
    primary = merging
      ? <Button disabled={exporting || !!nothing} title={nothing} onClick={() => void exportMany(lessons, false)}>Esporta il PDF unico</Button>
      : <Button disabled={exporting || !hasFinal(lesson)} onClick={() => void saveCurrent()}>{left.some((l) => l.id !== lesson.id) ? 'Salva e passa al successivo' : 'Salva questo PDF'}</Button>
    const targets = saved.size && leftReady.length && !merging ? left : lessons
    quick = <Button variant="outline" disabled={exporting || !!nothing} onClick={() => void exportMany(targets, true)}
      title={nothing ?? (ready.length < lessons.length ? `${lessons.length - ready.length} senza documento finale restano fuori` : undefined)}>
      {targets === lessons ? 'Salva tutti con impostazioni predefinite' : leftReady.length === 1 ? "Salva l'altro con impostazioni predefinite" : `Salva gli altri ${leftReady.length} con impostazioni predefinite`}
    </Button>
  } else if (multi) {
    primary = <Button disabled={exporting || !!nothing} title={nothing} onClick={() => void exportMany(lessons, false)}>{spec.many}</Button>
  } else {
    primary = <Button disabled={exporting || (needsFinal && !hasFinal(lesson))} onClick={() => void saveCurrent()}>{spec.save}</Button>
  }

  return (
    <div className="rt-screen-body flex h-dvh min-h-0 flex-col max-md:h-[calc(100dvh-60px-env(safe-area-inset-bottom))]" data-testid="export-page">
      <PageHeader title={multi ? `Esporta ${lessons.length} lezioni` : lessonTitle(lesson)} back={{ onClick: back, label: 'Indietro' }}
        className="mr-[calc(-1*var(--screen-panel))]"
        actions={<div className="flex items-center gap-1.5 max-md:w-full">
          <SlideToggle label="Cosa esportare" testId="export-format" value={format} onChange={changeFormat} className="max-md:min-w-0 max-md:flex-1 max-md:[&_button]:px-1 max-md:[&_button]:text-meta"
            options={FORMATS.map(({ value, label }) => ({ value, label: phone ? label.replace('Lezione ', '') : label }))} />
          <RecentExportsButton lessonIds={lessons.map((l) => l.id)} />
          {format === 'pdf' && <ScreenSettingsButton label="Impostazioni del PDF" open={panelOpen} onToggle={() => setPanelOpen(!panelOpen)} testId="pdf-settings-btn" />}
        </div>} />
      {format === 'pdf' && panelOpen && <PdfSettings options={options} images={images} preview={preview?.lesson === lesson.id ? preview.value : null}
        lessons={multi && <LessonsSection list={list} merge={merge} onMerge={setMerge} />}
        canReset={!isDefault || !same(defaults, PDF_DEFAULTS) || Object.keys(images).length > 0} canSaveDefaults={!isDefault}
        onOptions={changeOptions} onImages={changeImages} onReset={reset} onSaveDefaults={() => setDefaults(options)} onClose={() => setPanelOpen(false)} />}
      {format !== 'pdf' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="mx-auto flex max-w-2xl flex-col gap-3">
            {!multi && needsFinal && !hasFinal(lesson) ? <LessonNotReady lesson={lesson} preparation={preparation} /> : <div className="rounded-lg border bg-card p-2">{list}</div>}
            {format === 'zip' && <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-5 py-3 text-body">
              <label htmlFor="export-study">Includi lo stato di studio</label>
              <Switch id="export-study" label="Includi lo stato di studio" checked={study} onChange={setStudy} />
            </div>}
            {preparation.error && multi && <Alert tone="danger">{preparation.error}</Alert>}
          </div>
        </div>
      ) : !hasFinal(lesson) ? <div className="flex min-h-0 flex-1 overflow-y-auto"><LessonNotReady lesson={lesson} preparation={preparation} /></div>
        : <PdfPreviewArea key={lesson.id} lesson={lesson} options={options} images={images} onOptions={changeOptions} onImages={changeImages} onPreview={onPreview} />}
      <div ref={dock} className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-background px-5 py-3 max-md:px-4" data-testid="export-actions">
        {multi && format === 'pdf' && <div className="mr-auto flex min-w-0 items-center gap-1">
          <IconButton label="Lezione precedente" icon={ChevronLeft} side="top" unavailable={index === 0 ? 'è la prima' : null} onClick={() => setIndex(index - 1)} />
          <span className="shrink-0 text-meta tabular-nums text-muted-foreground">{index + 1} di {lessons.length}</span>
          <IconButton label="Lezione successiva" icon={ChevronRight} side="top" unavailable={index >= lessons.length - 1 ? "è l'ultima" : null} onClick={() => setIndex(index + 1)} />
          <span className="min-w-0 truncate text-body max-lg:hidden">{lessonTitle(lesson)}</span>
        </div>}
        {quick && <span className="flex max-md:order-last max-md:basis-full max-md:[&>*]:flex-1">{quick}</span>}
        {primary}
      </div>
    </div>
  )
}

function LessonsSection({ list, merge, onMerge }: { list: ReactNode; merge: boolean; onMerge: (on: boolean) => void }) {
  return (
    <PanelSection title="Lezioni">
      <PanelRow className="px-1 py-0">{list}</PanelRow>
      <PanelSwitch id="pdf-merge" label="Unisci in un solo PDF" checked={merge} onChange={onMerge} />
    </PanelSection>
  )
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const PAPER_MAX = 820

function PdfPreviewArea({ lesson, options, images, onOptions, onImages, onPreview }: {
  lesson: Lesson; options: PdfOptions; images: PdfImages
  onOptions: (change: Partial<PdfOptions>) => void; onImages: (images: PdfImages) => void
  onPreview: (preview: PdfPreview) => void
}) {
  const [qr] = usePreference(PDF_QR_PREFERENCE, true)
  const { preview: latest, error, busy, refresh } = usePdfPreview(lesson.id, options, images, qr)
  const [preview, setPreview] = useState<PdfPreview | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [zoom, setZoom] = useState(2)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => setRoom(el.clientWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(el)
    return () => observer?.disconnect()
  }, [])
  // Ferma da un po', l'anteprima si chiude sul computer: alla prima pagina mancante si rifà, una volta sola.
  const expired = useRef<string | null>(null)
  const id = preview?.id
  const onExpired = useCallback(() => {
    if (!id || expired.current === id) return
    expired.current = id
    refresh()
  }, [id, refresh])
  const width = Math.round(Math.max(240, Math.min(PAPER_MAX, room - (room < 640 ? 24 : 64))) * ZOOMS[zoom])
  const shownWidth = useRef(width)
  useLayoutEffect(() => { shownWidth.current = width })
  useEffect(() => {
    if (!latest) return
    let current = true
    const area = scroller.current?.getBoundingClientRect()
    const visible = Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-page]') ?? []).filter((el) => {
      const r = el.getBoundingClientRect()
      return area && r.bottom > area.top && r.top < area.bottom
    }).map((el) => Number(el.dataset.page))
    void preloadPages(lesson.id, latest, visible.length ? visible : [1], shownWidth.current).then(() => {
      if (!current) return
      setPreview(latest)
      onPreview(latest)
    })
    return () => { current = false }
  }, [latest, lesson.id, onPreview])
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-muted">
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto py-6" data-testid="pdf-preview" aria-busy={busy}>
        {error && <div className="mx-auto mb-4 flex max-w-xl flex-col items-start gap-2 px-4"><Alert tone="danger">{error}</Alert><Button size="sm" variant="outline" onClick={refresh}>Riprova</Button></div>}
        {preview && room > 0 ? <PdfPaper lessonId={lesson.id} preview={preview} options={options} images={images} width={width} scroller={scroller}
          onOptions={onOptions} onImages={onImages} onExpired={onExpired} />
          : !error && <div className="mx-auto grid place-items-center bg-white shadow-panel" style={{ width, aspectRatio: '210 / 297' }}>
            <LoaderCircle className="size-7 animate-spin text-neutral-400" aria-label="Preparo l'anteprima" />
          </div>}
      </div>
      <div className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-lg border bg-card p-0.5 shadow-panel">
        <IconButton label="Rimpicciolisci" icon={ZoomOut} side="top" unavailable={zoom === 0 ? 'è il minimo' : null} onClick={() => setZoom(zoom - 1)} />
        <IconButton label="Ingrandisci" icon={ZoomIn} side="top" unavailable={zoom === ZOOMS.length - 1 ? 'è il massimo' : null} onClick={() => setZoom(zoom + 1)} />
        {preview && <span className="flex items-center gap-1.5 px-2 text-meta tabular-nums text-muted-foreground" data-testid="pdf-page-count">
          {preview.pages.length === 1 ? '1 pagina' : `${preview.pages.length} pagine`}
          {busy && <LoaderCircle className="size-3.5 animate-spin" aria-hidden />}
        </span>}
      </div>
    </div>
  )
}
