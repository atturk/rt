import { CaptureUpdateAction, Excalidraw, MainMenu, reconcileElements, restoreElements, viewportCoordsToSceneCoords } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { openGuide } from '@/lib/guide'
import { BoardButton } from './BoardButton'
import { ImageMenu, MediaPicker } from './BoardPicker'
import { protectImage } from './darken'
import { attachInk, detachInk, selectedImage, type SelectedImage } from './groups'
import { CopyIcon, CropIcon, DetachIcon, GoIcon, KeysIcon, StyleIcon, TrashIcon } from './icons'
import { fetchPictures, insertPictures, type Picture } from './images'
import { watchPen } from './penInput'
import { BoardSync, readView, saveView, type BoardStatus } from './sync'
import { locate, putBack, show, snapshot } from './stamp'
import type { AppState, BoardApi, BoardBridge, BoardControls, BoardMedia, ExcalidrawElement } from './types'
import { isVideoLink } from './video'
import './board.css'

window.EXCALIDRAW_ASSET_PATH = '/lavagna/'

/** Penna più fine delle forme: serve a scrivere in piccolo. */
const PEN_WIDTH = 0.5
const SHAPE_WIDTH = 1
/** Sotto questa larghezza accanto agli strumenti non c'è posto per altri pulsanti. */
const NARROW = 1000
const PANEL_KEY = 'rt-device:lavagna-pannello'
/** Un'interruzione più breve di così non merita un avviso. */
const WARN_AFTER_MS = 2000
const NO_PANEL = new Set(['selection', 'eraser', 'hand', 'laser', 'frame', 'image', 'embeddable'])

export type BoardProps = {
  lessonId: number
  theme: 'light' | 'dark'
  /** pane: riquadro dello Studio (pannello dello strumento chiuso); page: a tutto schermo; float: accanto al testo, con la barra di RT. */
  mode: 'pane' | 'page' | 'float'
  /** Comandi per una barra fuori dalla lavagna; null quando si chiude. */
  onControls?: (controls: BoardControls | null) => void
  onTool?: (tool: string) => void
  unitMedia: BoardMedia[]
  /** null finché non si caricano. */
  lessonMedia: BoardMedia[] | null
  onOpenUnit?: (unit: string) => void
  onStatus?: (status: BoardStatus, devices: number) => void
  /** Nello Studio si è aperta un'altra unità. */
  onUnit?: () => void
  topRight?: ReactNode
}

type Deferred = { promise: Promise<void>; resolve: () => void }
function deferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

const imageFiles = (data: DataTransfer | null) => Array.from(data?.files ?? []).filter((file) => file.type.startsWith('image/'))

/** Immagine di RT trascinata dal testo o dal visore: arriva come indirizzo, non come file. */
function draggedLessonImage(data: DataTransfer | null): string | null {
  const url = data?.getData('text/uri-list').split('\n')[0]?.trim()
  if (!url) return null
  try {
    const { origin, pathname, search } = new URL(url)
    return origin === window.location.origin && pathname.startsWith('/api/v1/lessons/') ? pathname + search : null
  } catch {
    return null
  }
}

globalThis.__rtProtectImage = protectImage

export default function Board({ lessonId, theme, mode, unitMedia, lessonMedia, onOpenUnit, onStatus, onUnit, topRight, onControls, onTool }: BoardProps) {
  const root = useRef<HTMLDivElement>(null)
  const [api, setApi] = useState<BoardApi | null>(null)
  const sync = useRef<BoardSync | null>(null)
  const latest = useRef<readonly ExcalidrawElement[]>([])
  const seen = useRef(new Set<string>())
  const widths = useRef({ pen: PEN_WIDTH, shape: SHAPE_WIDTH, tool: 'selection' as string })
  const [offline, setOffline] = useState(false)
  const [menu, setMenu] = useState<{ left: number; top: number; up: boolean } | null>(null)
  const [picker, setPicker] = useState<'unit' | 'lesson' | null>(null)
  const [busy, setBusy] = useState(false)
  const [image, setImage] = useState<(SelectedImage & { left: number; top: number }) | null>(null)
  const [styled, setStyled] = useState(false)
  const [panel, setPanel] = useState(() => mode === 'page' || localStorage.getItem(PANEL_KEY) === 'aperto')
  const statusRef = useRef(onStatus)
  const unitRef = useRef(onUnit)
  const toolRef = useRef(onTool)
  const loaded = useRef<Deferred>(null)
  loaded.current ??= deferred()
  useEffect(() => { statusRef.current = onStatus; unitRef.current = onUnit; toolRef.current = onTool })

  const initialData = useMemo(() => {
    const view = readView(lessonId)
    return { appState: {
      currentItemRoughness: 0, currentItemStrokeWidth: SHAPE_WIDTH, viewBackgroundColor: '#ffffff',
      ...(view ? { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom as AppState['zoom']['value'] } } : {}),
    } }
  }, [lessonId])

  // Sincronizzazione con il computer e gli altri dispositivi.
  useEffect(() => {
    if (!api) return
    const status = { value: 'connecting' as BoardStatus, devices: 1 }
    const report = () => statusRef.current?.(status.value, status.devices)
    let warning: ReturnType<typeof setTimeout> | undefined
    const warn = () => {
      if (status.value === 'offline') warning ??= setTimeout(() => setOffline(true), WARN_AFTER_MS)
      else { clearTimeout(warning); warning = undefined; setOffline(false) }
    }
    const current = new BoardSync(lessonId, {
      // Smontando la pagina Excalidraw svuota la scena: si salva l'ultima vista.
      elements: () => { const now = api.getSceneElementsIncludingDeleted(); return now.length ? now : latest.current },
      files: () => api.getFiles(),
      background: () => api.getAppState().viewBackgroundColor,
      merge: (remote, background) => {
        for (const e of remote) seen.current.add(e.id)
        const elements = reconcileElements(api.getSceneElementsIncludingDeleted(), restoreElements(remote, null) as unknown as Parameters<typeof reconcileElements>[1], api.getAppState())
        api.updateScene({ elements, ...(background ? { appState: { viewBackgroundColor: background } } : {}), captureUpdate: CaptureUpdateAction.NEVER })
        // Safari e l'app del Mac disegnano le scritte prima che il carattere sia pronto, e non le rifanno.
        if (remote.some((e) => e.type === 'text' && !e.isDeleted)) void api.rtRedrawTexts()
      },
      addFiles: (files) => api.addFiles(files),
    }, {
      status: (value) => { status.value = value; report(); warn() },
      unit: () => unitRef.current?.(),
      devices: (count) => { status.devices = count; report() },
      scene: () => {
        const elements = api.getSceneElements()
        if (elements.length && !readView(lessonId)) api.scrollToContent(elements, { fitToViewport: true, viewportZoomFactor: 0.9, maxZoom: 1 })
        loaded.current?.resolve()
      },
      fileError: () => api.setToast({ message: 'Un\'immagine non si può salvare: è troppo grande o non valida.', duration: 5000 }),
    })
    sync.current = current
    current.start()
    return () => { clearTimeout(warning); current.stop(); sync.current = null }
  }, [api, lessonId])

  const add = useCallback(async (load: () => Promise<{ pictures: Picture[]; failed: number }>, at?: { x: number; y: number }) => {
    if (!api) return
    setBusy(true)
    try {
      const { pictures, failed } = await load()
      const lost = failed + await insertPictures(api, pictures, at)
      if (lost) api.setToast({ message: lost === 1 ? 'Un\'immagine non si legge.' : `${lost} immagini non si leggono.`, duration: 5000 })
    } finally {
      setBusy(false)
      setPicker(null)
      root.current?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
    }
  }, [api])
  const addFiles = useCallback((files: File[], at?: { x: number; y: number }) => {
    if (files.length) void add(async () => ({ pictures: files.map((blob) => ({ blob })), failed: 0 }), at)
  }, [add])

  // Agganci del codice di Excalidraw corretto, penna, incolla, trascina e tastiera.
  useEffect(() => {
    const board = root.current
    if (!board || !api) return
    const bridge: BoardBridge = {
      penPoints: [],
      onHelp: () => openGuide('lavagna'),
      onImage: () => {
        const icon = board.querySelector('[data-testid="toolbar-image"]')?.closest('.ToolIcon')?.getBoundingClientRect()
        const button = icon?.width ? icon : null // nella lavagna flottante gli strumenti di Excalidraw non ci sono
        const box = board.getBoundingClientRect()
        const left = Math.min(Math.max((button ? button.left + button.width / 2 : box.left + box.width / 2) - box.left, 124), Math.max(124, box.width - 124))
        const up = Boolean(button && button.top - box.top > box.height / 2)
        setMenu({ left, up, top: button ? (up ? box.bottom - button.top : button.bottom - box.top) + 8 : 8 })
      },
    }
    globalThis.__rtBoard = bridge
    const unwatchPen = watchPen(board, bridge)

    const pointer = { x: 0, y: 0, inside: false }
    const track = (event: PointerEvent) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
      pointer.inside = event.target instanceof HTMLCanvasElement && board.contains(event.target)
    }
    const scenePoint = (event: { clientX: number; clientY: number }) => viewportCoordsToSceneCoords(event, api.getAppState())
    const active = () => board.contains(document.activeElement)
    const onPaste = (event: ClipboardEvent) => {
      const target = document.activeElement
      if (!active() || target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return
      const files = imageFiles(event.clipboardData)
      if (!files.length) return
      event.preventDefault()
      event.stopImmediatePropagation()
      addFiles(files, pointer.inside ? scenePoint({ clientX: pointer.x, clientY: pointer.y }) : undefined)
    }
    // Excalidraw aprirebbe un file .excalidraw o un PNG con la scena dentro al posto della lavagna.
    const onDrop = (event: DragEvent) => {
      const files = imageFiles(event.dataTransfer)
      const url = draggedLessonImage(event.dataTransfer)
      if (!files.length && !url && !event.dataTransfer?.files.length) return
      event.preventDefault()
      event.stopPropagation()
      const at = scenePoint(event)
      if (files.length) addFiles(files, at)
      else if (url) void add(() => fetchPictures([{ key: url, url, label: '' }]), at)
    }
    // Le scorciatoie della pagina (window) non devono scattare mentre si usa la lavagna; ⇧M sì, sposta il riquadro.
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && (board.contains(event.target) || event.target.closest('.rt-board-over')) && !(event.shiftKey && event.key.toLowerCase() === 'm')) event.stopPropagation()
    }
    // «0» aprirebbe la Libreria.
    const noLibrary = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement
      if (event.key === '0' && !typing && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) event.stopPropagation()
    }
    // Clic sullo strumento già attivo: si torna al puntatore e il suo pannello si chiude.
    let again: Element | null = null
    const onToolDown = (event: PointerEvent) => {
      const tool = event.target instanceof Element ? event.target.closest('.ToolIcon') : null
      const radio = tool?.querySelector<HTMLInputElement>('input[type=radio][name="editor-current-shape"]')
      again = tool && radio?.checked && radio.dataset.testid !== 'toolbar-selection' ? tool : null
    }
    const onToolClick = (event: MouseEvent) => {
      if (!again || !(event.target instanceof Node) || !again.contains(event.target)) return
      again = null
      event.preventDefault()
      event.stopPropagation()
      api.setActiveTool({ type: 'selection' })
      api.updateScene({ appState: { selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: null }, captureUpdate: CaptureUpdateAction.NEVER })
    }
    window.addEventListener('pointermove', track, true)
    document.addEventListener('paste', onPaste, true)
    document.addEventListener('keydown', onKey)
    board.addEventListener('keydown', noLibrary, true)
    board.addEventListener('drop', onDrop, true)
    board.addEventListener('pointerdown', onToolDown, true)
    board.addEventListener('click', onToolClick, true)
    return () => {
      unwatchPen()
      if (globalThis.__rtBoard === bridge) globalThis.__rtBoard = undefined
      window.removeEventListener('pointermove', track, true)
      document.removeEventListener('paste', onPaste, true)
      document.removeEventListener('keydown', onKey)
      board.removeEventListener('keydown', noLibrary, true)
      board.removeEventListener('drop', onDrop, true)
      board.removeEventListener('pointerdown', onToolDown, true)
      board.removeEventListener('click', onToolClick, true)
    }
  }, [api, add, addFiles])

  useEffect(() => {
    if (!api) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = api.onScrollChange((scrollX, scrollY, zoom) => {
      clearTimeout(timer)
      const { width, height } = api.getAppState()
      timer = setTimeout(() => saveView(lessonId, { scrollX, scrollY, zoom: zoom.value, width, height }), 300)
    })
    // Riquadro spostato, a tutto schermo o su un'altra pagina: al centro resta quello che c'era.
    const saved = readView(lessonId)
    let size = saved?.width && saved.height ? { width: saved.width, height: saved.height } : null
    const resized = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (!width || !height) return
      root.current?.toggleAttribute('data-narrow', width < NARROW)
      if (size && (size.width !== width || size.height !== height)) {
        const { scrollX, scrollY, zoom } = api.getAppState()
        api.updateScene({ appState: { scrollX: scrollX + (width - size.width) / 2 / zoom.value, scrollY: scrollY + (height - size.height) / 2 / zoom.value }, captureUpdate: CaptureUpdateAction.NEVER })
      }
      size = { width, height }
    })
    if (root.current) resized.observe(root.current)
    return () => { off(); resized.disconnect(); clearTimeout(timer) }
  }, [api, lessonId])

  const onChange = useCallback((elements: readonly ExcalidrawElement[], state: AppState) => {
    if (!api) return
    if (elements.length) latest.current = elements
    sync.current?.changed()

    // La penna ha il suo spessore, diverso da quello delle forme.
    const tool = state.activeTool.type
    if ((tool === 'freedraw') !== (widths.current.tool === 'freedraw')) {
      widths.current[tool === 'freedraw' ? 'shape' : 'pen'] = state.currentItemStrokeWidth
      api.updateScene({ appState: { currentItemStrokeWidth: widths.current[tool === 'freedraw' ? 'pen' : 'shape'] }, captureUpdate: CaptureUpdateAction.NEVER })
    }
    if (tool !== widths.current.tool) toolRef.current?.(tool)
    widths.current.tool = tool

    const still = state.cursorButton !== 'down' && !state.newElement && !state.editingTextElement && !state.multiElement
    if (still) {
      const fresh = new Set<string>()
      for (const e of elements) if (!e.isDeleted && !seen.current.has(e.id)) { fresh.add(e.id); seen.current.add(e.id) }
      if (fresh.size) attachInk(api, fresh)
    }

    setStyled(!NO_PANEL.has(tool) || Object.keys(state.selectedElementIds).length > 0)
    const selected = still && !state.croppingElementId && !state.selectedElementsAreBeingDragged && !state.openDialog
      ? selectedImage(elements, state.selectedElementIds) : null
    const element = selected && elements.find((e) => e.id === selected.id)
    const next = selected && element ? {
      ...selected,
      left: Math.round(Math.min(Math.max((element.x + element.width / 2 + state.scrollX) * state.zoom.value, 120), state.width - 120)),
      top: Math.round(Math.min(Math.max((element.y + state.scrollY) * state.zoom.value - 64, mode === 'float' ? 8 : 72), state.height - (mode === 'float' ? 52 : 120))),
    } : null
    setImage((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
  }, [api, mode])

  useEffect(() => {
    if (!api || !onControls) return
    onControls({
      loaded: loaded.current!.promise,
      tool: (name) => {
        api.setActiveTool({ type: name })
        root.current?.querySelector<HTMLElement>('.excalidraw')?.focus({ preventScroll: true })
      },
      image: () => globalThis.__rtBoard?.onImage?.(),
      undo: () => root.current?.querySelector<HTMLButtonElement>('[data-testid="button-undo"]')?.click(),
      style: () => api.updateScene({ appState: { openMenu: api.getAppState().openMenu === 'shape' ? null : 'shape' }, captureUpdate: CaptureUpdateAction.NEVER }),
      moved: () => api.refresh(),
      snapshot: () => snapshot(api),
      open: (copies, view) => {
        const found = locate(api.getSceneElementsIncludingDeleted(), copies as ExcalidrawElement[], view)
        show(api, found.view)
        return found.missing.length
      },
      putBack: (copies, view) => putBack(api, copies as ExcalidrawElement[], view),
    })
    return () => onControls(null)
  }, [api, onControls])

  const togglePanel = () => {
    setPanel(!panel)
    if (mode === 'pane') localStorage.setItem(PANEL_KEY, panel ? 'chiuso' : 'aperto')
  }
  const closeMenu = useCallback(() => setMenu(null), [])
  const pickerDialog = picker && <MediaPicker title={picker === 'unit' ? 'Media dell\'unità' : 'Media della lezione'} busy={busy}
    items={picker === 'unit' ? unitMedia : lessonMedia ?? []} loading={picker === 'lesson' && !lessonMedia}
    onClose={() => setPicker(null)} onAdd={(items) => void add(() => fetchPictures(items))} />
  const selected = () => api?.getSceneElements().find((e) => e.id === image?.id)

  return (
    <div ref={root} className="rt-board" data-testid="board" data-theme={theme} data-mode={mode} data-panel={panel ? 'open' : 'closed'}>
      <Excalidraw
        excalidrawAPI={(value) => setApi(value as BoardApi)}
        initialData={initialData}
        onChange={onChange}
        langCode="it-IT"
        theme={theme}
        name="Lavagna"
        autoFocus={mode === 'page'}
        aiEnabled={false}
        validateEmbeddable={isVideoLink}
        renderTopRightUI={topRight ? () => <div className="rt-board-top">{topRight}</div> : undefined}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false } }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Item icon={KeysIcon} shortcut="?" onSelect={() => openGuide('lavagna')}>Scorciatoie</MainMenu.Item>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
      {offline && (
        <div role="alert" className="rt-board-island rt-board-offline" data-testid="board-offline">
          <span>Computer non raggiungibile: le modifiche partono quando torna</span>
          <button type="button" className="rt-board-text" onClick={() => sync.current?.connect()}>Riprova</button>
        </div>
      )}
      {styled && (
        <div className="rt-board-island rt-board-panel-toggle">
          <BoardButton label="Colori e spessore" icon={StyleIcon} aria-pressed={panel} data-testid="board-panel-toggle" onClick={togglePanel} />
        </div>
      )}
      {image && api && (
        <div role="toolbar" aria-label="Immagine selezionata" className="rt-board-island rt-board-image-bar" data-testid="board-image-bar" style={{ left: image.left, top: image.top }}>
          <BoardButton label="Ritaglia" icon={CropIcon} onClick={() => api.rtCrop(image.id)} />
          {image.ink && <BoardButton label="Stacca le scritte" icon={DetachIcon} onClick={() => { const e = selected(); if (e) detachInk(api, e) }} />}
          {image.origin.unit && onOpenUnit && <BoardButton label={`Vai all'unità ${image.origin.unit}`} icon={GoIcon} onClick={() => onOpenUnit(image.origin.unit!)} />}
          <BoardButton label="Duplica" icon={CopyIcon} onClick={() => api.rtAction('duplicateSelection')} />
          <BoardButton label="Elimina" icon={TrashIcon} onClick={() => api.rtAction('deleteSelectedElements')} />
        </div>
      )}
      {menu && <ImageMenu anchor={menu} unitCount={unitMedia.length} lessonCount={lessonMedia?.length ?? null} onClose={closeMenu}
        onPick={(scope) => { setMenu(null); setPicker(scope) }} onFiles={(files) => addFiles(files)} />}
      {mode === 'float' ? pickerDialog && createPortal(<div className="rt-board-over" data-theme={theme}>{pickerDialog}</div>, document.body) : pickerDialog}
    </div>
  )
}
