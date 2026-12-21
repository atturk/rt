import { AtomicCodeMirrorEditor, type AtomicCodeMirrorEditorHandle } from '@atomic-editor/editor'
import '@atomic-editor/editor/styles.css'
import { Compartment, Transaction, type EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { Check, Circle, LoaderCircle, Lock } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type MouseEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'

import { api, ApiError, CSRF_COOKIE, CSRF_HEADER, errorMessage, readCookie, unwrap, type Schemas } from '@/api/client'
import { imageKeys, uploadEditorImage } from '@/api/images'
import { registerEditorFlush } from '@/lib/editorSession'
import { Alert } from '@/components/ui/alert'
import { saveFile } from '@/lib/fileExport'
import { lessonImageUploads } from './lessonImages'
import { useRelevance } from '@/api/relevance'
import { lessonKeys, useIssues } from '@/api/hooks'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'
import { parseIssueOrder, sortIssues } from '@/lib/issueOrder'
import { activeUnit } from '@/lib/audio'
import { markdownBlocks, partOfRange } from '@/lib/documentParts'
import { useLessonAudio } from './audio'
import { DocumentMenu, type PartLocator } from './DocumentMenu'
import { EditorAudioLines } from './EditorAudioLines'
import { reviewSelection } from './reviewSelection'
import { EnrichmentPortals } from './Enrichment'
import { lessonEnrichmentBlocks } from './lessonEnrichmentBlocks'
import { lessonMath } from './lessonMath'
import { lessonImages, lessonUnits, setLinkedUnit, setSlots, setUnitTasks, unitRanges } from './lessonUnits'
import { lessonImageStrips } from './lessonImageStrips'
import type { UnitTask } from './lessonWorkflow'
import { lessonClassifier, setClassifier } from './lessonClassifier'
import { ISSUE_EVENT, issuePosition, lessonReview, setReview } from './lessonReview'
import { lessonStudyNotes, setStudyNotes, STUDY_NOTE_EVENT, noteRange } from './lessonStudyNotes'
import { useStudyNotes } from '@/api/studyNotes'
import { issueOf } from './reviewIssues'
import { EditorToolbar } from './EditorToolbar'
import { lessonFolding } from './lessonFolding'
import { editorKeymap, type ShortcutPreferences } from './markdownShortcuts'
import { usePreference } from '@/lib/preferences'
import { SEEK_EVENT, timecodeLock } from './timecodeLock'
import { lessonShortcuts, setUnitShortcuts } from './lessonShortcuts'
import { EDITOR_SCROLL_EVENT } from '@/lib/lessonPanel'
import { normalizeMarkdown } from './markdownNormalize'

// Solo su Mac ctrl+clic è un clic destro; altrove ctrl+clic aggiunge un cursore.
const macCtrlClick = () => typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)

type Problem = Schemas['DocumentEditProblem']
export type EditorSaveStatus =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'saved'; fading?: boolean }
  | { kind: 'error'; message: string }

type Status =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'saved'; final: boolean; fading?: boolean }
  | { kind: 'invalid'; problems: Problem[] }
  | { kind: 'error'; message: string; busy: boolean }

const DEFAULT_SHORTCUTS: ShortcutPreferences = {}
const SAVE_DELAY_MS = 1200
const SAVED_FADE_MS = 1600
const SAVED_CLEAR_MS = 2200
// Il lease blocca i job della lezione: si prende alla prima modifica e si lascia dopo un po' di quiete.
const LEASE_IDLE_MS = 60 * 1000
const LEASE_RENEW_MS = 4 * 60 * 1000

function applyMinimalDocUpdate(view: EditorView, nextDoc: string) {
  const current = view.state.doc.toString()
  if (current === nextDoc) return
  let start = 0
  const minLen = Math.min(current.length, nextDoc.length)
  while (start < minLen && current.charCodeAt(start) === nextDoc.charCodeAt(start)) start++
  let endCurrent = current.length
  let endNext = nextDoc.length
  while (endCurrent > start && endNext > start && current.charCodeAt(endCurrent - 1) === nextDoc.charCodeAt(endNext - 1)) {
    endCurrent--
    endNext--
  }
  const sel = view.state.selection.main
  const clamp = (pos: number) => Math.min(Math.max(pos, 0), nextDoc.length)
  view.dispatch({
    changes: { from: start, to: endCurrent, insert: nextDoc.slice(start, endNext) },
    selection: { anchor: clamp(sel.anchor), head: clamp(sel.head) },
    annotations: Transaction.addToHistory.of(false),
  })
}


function problemsOf(error: unknown): Problem[] | null {
  if (!(error instanceof ApiError) || error.code !== 'document_invalid') return null
  const errors = (error.details as { errors?: Problem[] } | undefined)?.errors
  return Array.isArray(errors) ? errors : null
}

function viewOf(handle: AtomicCodeMirrorEditorHandle | null): EditorView | null {
  const content = handle?.getContentDOM()
  return content ? EditorView.findFromDOM(content) : null
}

export type LessonEditorActions = { flush: () => Promise<void> }

type Props = {
  unitTasks?: Record<string, UnitTask>
  classifierOpen?: boolean
  reviewOpen?: boolean
  onDocumentChange?: (markdown: string) => void
  actionsRef?: RefObject<LessonEditorActions | null>
  lessonId: number
  document: Schemas['LessonDocument']
  hasAudio: boolean
  /** Rielaborazione pronta (per il menu contestuale). */
  ready: boolean
  /** Un job sta lavorando sulla lezione: si legge soltanto. */
  locked: boolean
  /** Si sta modificando (lease preso): le fasi aspettano. */
  onEditingChange?: (editing: boolean) => void
  /** Stato di salvataggio mostrato nella barra in alto della pagina lezione. */
  onSaveStatusChange?: (status: EditorSaveStatus) => void
}

/**
 * Documento della lezione come in Obsidian (atomic-editor): si legge e si modifica nello stesso
 * posto, il Markdown si vede reso e i segni compaiono solo sulla riga del cursore. Le modifiche
 * si salvano da sole nella bozza dopo una breve pausa; i timecode sono bloccati (clic: ascolta,
 * triplo clic: modifica). Il documento finale va poi ricreato con la fase Documento.
 */
function extractImageNames(doc: string): Set<string> {
  const set = new Set<string>()
  const regex = /!\[[^\]]*\]\((?:\.\/)?assets\/images\/([A-Za-z0-9_.-]+)(?:#[^)]*)?\)/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(doc)) !== null) {
    set.add(m[1])
  }
  return set
}

function areSetsEqual<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

export function LessonEditor({
 lessonId, document: doc, hasAudio, ready, locked, onEditingChange, onSaveStatusChange, actionsRef, reviewOpen = false, classifierOpen = false, onDocumentChange, unitTasks }: Props) {
  const handle = useRef<AtomicCodeMirrorEditorHandle | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [showToolbar] = usePreference('editor.toolbar', false)
  const [shortcuts] = usePreference<ShortcutPreferences>('editor.shortcuts', DEFAULT_SHORTCUTS)
  const [shortcutCompartment] = useState(() => new Compartment())
  const [editor, setEditor] = useState<{ view: EditorView; state: EditorState } | null>(null)
  const { currentTime, seek } = useLessonAudio()
  const current = hasAudio ? activeUnit(doc.sections, currentTime) : null
  const unitIds = useMemo(() => doc.sections.map((s) => s.unit_id), [doc.sections])
  const [params, setParams] = useSearchParams()
  const relevance = useRelevance(lessonId, classifierOpen)
  const classifierUnits = classifierOpen ? relevance.data?.units : undefined
  const review = useIssues(lessonId, reviewOpen)
  const reviewItems = reviewOpen ? review.data?.items : undefined
  const selectedIssue = reviewItems?.find((i) => issueOf(i).id === params.get('issue')) ?? sortIssues(reviewItems?.filter((i) => !i.decision) ?? [], parseIssueOrder(params.get('ordine')), (item) => ({ ...issueOf(item), startSeconds: item.context?.start_s }))[0]
  const selectedIssueId = selectedIssue ? issueOf(selectedIssue).id : null
  const { hash, state: routerState } = useLocation()
  const navigate = useNavigate()
  const studyNotes = useStudyNotes(lessonId)
  const notesPanelOpen = params.get('panel') === 'note'
  const selectedNoteId = params.get('note') ? Number(params.get('note')) : null

  // Il testo che l'editor mostra al montaggio; cambia (e l'editor riparte) solo se il documento
  // cambia sul server per altre vie (un job), non per i nostri salvataggi.
  const [source, setSource] = useState<{ key: number; markdown: string; keepFocus?: boolean }>({ key: 0, markdown: doc.markdown })
  const [text, setText] = useState(doc.markdown)
  const textRef = useRef(doc.markdown)
  const saved = useRef(doc.markdown)
  const lastSavedInput = useRef(doc.markdown)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [externalUpdate, setExternalUpdate] = useState<string | null>(null)
  const [lease, setLease] = useState<string | null>(null)
  const client = useQueryClient()
  // Ultimo Markdown visto dal server, e se la prossima novità è l'eco di un nostro salvataggio.
  const server = useRef(doc.markdown)
  const pendingRestoreRef = useRef<{ anchor: number; head: number; focused: boolean; scrollTop: number } | null>(null)

  const isDirty = useCallback((current: string) => {
    if (current === saved.current || current === lastSavedInput.current) return false
    return normalizeMarkdown(current) !== normalizeMarkdown(saved.current)
  }, [])

  const applyRemount = useCallback((nextMarkdown: string) => {
    const view = viewOf(handle.current)
    let focused = false
    if (view) {
      const sel = view.state.selection.main
      focused = Boolean(view.hasFocus || (surface.current && surface.current.contains(window.document.activeElement)))
      pendingRestoreRef.current = {
        anchor: sel.anchor,
        head: sel.head,
        focused,
        scrollTop: view.scrollDOM.scrollTop,
      }
    } else if (surface.current && surface.current.contains(window.document.activeElement)) {
      focused = true
      pendingRestoreRef.current = { anchor: 0, head: 0, focused: true, scrollTop: 0 }
    }
    saved.current = nextMarkdown
    server.current = nextMarkdown
    lastSavedInput.current = nextMarkdown
    textRef.current = nextMarkdown
    setText(nextMarkdown)
    onDocumentChange?.(nextMarkdown)
    setSource((s) => ({ key: s.key + 1, markdown: nextMarkdown, keepFocus: focused }))
  }, [onDocumentChange])

  useEffect(() => {
    if (doc.markdown === server.current) return
    server.current = doc.markdown
    if (doc.markdown === saved.current) {
      // oxlint-disable-next-line react/set-state-in-effect
      setExternalUpdate(null)
      return
    }
    const view = viewOf(handle.current)
    const currentText = view ? view.state.doc.toString() : textRef.current
    if (normalizeMarkdown(doc.markdown) === normalizeMarkdown(saved.current)) {
      // Eco normalizzato dal server (a capo finali, spazi, timecode, immagini): aggiorna senza rimontare.
      saved.current = doc.markdown
      setExternalUpdate(null)
      if (view && normalizeMarkdown(currentText) === normalizeMarkdown(doc.markdown)) {
        if (currentText !== doc.markdown) applyMinimalDocUpdate(view, doc.markdown)
        lastSavedInput.current = doc.markdown
        textRef.current = doc.markdown
        setText(doc.markdown)
        onDocumentChange?.(doc.markdown)
      }
      return
    }
    const focused = Boolean(view?.hasFocus || (surface.current && surface.current.contains(window.document.activeElement)))
    if (isDirty(currentText) || focused) {
      setExternalUpdate(doc.markdown)
      return
    }
    setExternalUpdate(null)
    applyRemount(doc.markdown)
  }, [doc.markdown, onDocumentChange, applyRemount, isDirty])

  useEffect(() => {
    if (!onSaveStatusChange) return
    if (status.kind === 'invalid') {
      onSaveStatusChange({ kind: 'error', message: 'Modifiche non compatibili con RT' })
    } else if (status.kind === 'error') {
      onSaveStatusChange({ kind: 'error', message: status.message })
    } else if (status.kind === 'saved') {
      onSaveStatusChange({ kind: 'saved', fading: status.fading })
    } else {
      onSaveStatusChange({ kind: status.kind })
    }
  }, [status, onSaveStatusChange])

  useEffect(() => {
    return () => { onSaveStatusChange?.({ kind: 'idle' }) }
  }, [onSaveStatusChange])

  useEffect(() => {
    if (status.kind !== 'saved' || status.fading) return
    const fadeTimer = window.setTimeout(() => {
      setStatus((cur) => (cur.kind === 'saved' ? { ...cur, fading: true } : cur))
    }, SAVED_FADE_MS)
    const clearTimer = window.setTimeout(() => {
      setStatus((cur) => (cur.kind === 'saved' ? { kind: 'idle' } : cur))
    }, SAVED_CLEAR_MS)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(clearTimer)
    }
  }, [status])

  const leaseRef = useRef<string | null>(null)
  const acquiringRef = useRef<Promise<string> | null>(null)
  const uploads = useRef(new Set<Promise<void>>())
  const [uploadCount, setUploadCount] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const savingRef = useRef<Promise<void> | null>(null)
  const acquire = useCallback((recover = false) => {
    if (acquiringRef.current) return acquiringRef.current
    const task = (async () => {
      const result = await unwrap(api.POST('/api/v1/lessons/{lesson_id}/document/lease', { params: { path: { lesson_id: lessonId }, query: { recover } } }))
      leaseRef.current = result.token
      setLease(result.token)
      return result.token
    })()
    acquiringRef.current = task
    void task.finally(() => { acquiringRef.current = null }).catch(() => undefined)
    return task
  }, [lessonId])

  const uploadImage = useCallback(async (file: File) => {
    const token = leaseRef.current ?? await acquire()
    const image = await uploadEditorImage(lessonId, file, token)
    void client.invalidateQueries({ queryKey: imageKeys.list(lessonId) })
    void client.invalidateQueries({ queryKey: ['enrichment'] })
    return image
  }, [acquire, lessonId, client])
  const uploadStarted = useCallback((task: Promise<void>) => {
    uploads.current.add(task)
    setUploadError(null)
    setUploadCount((n) => n + 1)
    void task.catch((error) => setUploadError(errorMessage(error))).finally(() => {
      uploads.current.delete(task)
      setUploadCount((n) => n - 1)
    })
  }, [])
  const extensions = useMemo(() => [
    shortcutCompartment.of(editorKeymap({})),
    lessonFolding,
    timecodeLock,
    lessonShortcuts,
    lessonUnits,
    lessonReview,
    lessonStudyNotes,
    lessonClassifier,
    lessonMath,
    lessonEnrichmentBlocks,
    lessonImages(lessonId),
    lessonImageStrips(lessonId),
    lessonImageUploads({ upload: uploadImage, started: uploadStarted }),
    // Anche il parsing in background cambia lo stato attivo della formattazione.
    EditorView.updateListener.of(update => setEditor({ view: update.view, state: update.state })),
    EditorView.contentAttributes.of({ 'aria-label': 'Documento della lezione', 'aria-multiline': 'true' }),
  ], [lessonId, uploadImage, uploadStarted, shortcutCompartment])

  useEffect(() => {
    const view = viewOf(handle.current)
    // Sincronizza lo stato esterno di CodeMirror dopo il suo montaggio.
    // oxlint-disable-next-line react/set-state-in-effect
    setEditor(view ? { view, state: view.state } : null)
    const pending = pendingRestoreRef.current
    if (view && pending) {
      pendingRestoreRef.current = null
      const len = view.state.doc.length
      const clamp = (pos: number) => Math.min(Math.max(pos, 0), len)
      view.dispatch({
        selection: { anchor: clamp(pending.anchor), head: clamp(pending.head) },
        annotations: Transaction.addToHistory.of(false),
      })
      view.scrollDOM.scrollTop = pending.scrollTop
      if (pending.focused) view.focus()
    } else if (pending) {
      pendingRestoreRef.current = null
    }
  }, [source.key])

  useEffect(() => {
    viewOf(handle.current)?.dispatch({ effects: shortcutCompartment.reconfigure(editorKeymap(shortcuts)) })
  }, [shortcutCompartment, shortcuts, source.key])

  const persist = useCallback(async (markdown: string, recover = false) => {
    setStatus({ kind: 'saving' })
    try {
      const prevImages = extractImageNames(saved.current)
      const nextImages = extractImageNames(markdown)
      const token = leaseRef.current ?? (await acquire(recover))
      const result = await unwrap(api.PUT('/api/v1/lessons/{lesson_id}/document/draft', {
        params: { path: { lesson_id: lessonId } }, body: { markdown, lease_token: token },
      }))
      const canonical = typeof result.markdown === 'string' ? result.markdown : markdown
      saved.current = canonical
      server.current = canonical
      lastSavedInput.current = markdown
      setExternalUpdate((cur) => (cur && normalizeMarkdown(cur) === normalizeMarkdown(canonical) ? null : cur))
      setStatus({ kind: 'saved', final: doc.final && result.changed })
      // rilegge documento, fasi e build da rifare
      void client.invalidateQueries({ queryKey: lessonKeys.all(lessonId) })
      void client.invalidateQueries({ queryKey: ['lessons'] })
      if (!areSetsEqual(prevImages, nextImages)) {
        void client.invalidateQueries({ queryKey: imageKeys.list(lessonId) })
      }
    } catch (error) {
      const problems = problemsOf(error)
      if (problems) setStatus({ kind: 'invalid', problems })
      else setStatus({ kind: 'error', message: errorMessage(error), busy: error instanceof ApiError && error.code === 'document_edit_busy' })
      throw error
    }
  }, [acquire, lessonId, doc.final, client])

  const save = useCallback(async (markdown: string, recover = false) => {
    if (savingRef.current) await savingRef.current.catch(() => undefined)
    if (!isDirty(markdown)) return
    const pending = persist(markdown, recover)
    savingRef.current = pending
    try { await pending } finally { if (savingRef.current === pending) savingRef.current = null }
  }, [persist, isDirty])
  const flush = useCallback(async () => {
    await Promise.all([...uploads.current])
    const markdown = viewOf(handle.current)?.state.doc.toString() ?? text
    await save(markdown)
    if (leaseRef.current) {
      await unwrap(api.DELETE('/api/v1/lessons/{lesson_id}/document/lease', { params: { path: { lesson_id: lessonId }, query: { token: leaseRef.current } } }))
      leaseRef.current = null
      setLease(null)
    }
  }, [text, save, lessonId])
  // I widget restano gli stessi mentre si scrive, ma il clic usa sempre il salvataggio attuale.
  const shortcutFlush = useRef(flush)
  useEffect(() => { shortcutFlush.current = flush }, [flush])
  const openStudy = useCallback((href: string) => {
    void shortcutFlush.current().then(() => navigate(href)).catch(error => {
      const problems = problemsOf(error)
      setStatus(problems ? { kind: 'invalid', problems } : {
        kind: 'error', message: errorMessage(error), busy: error instanceof ApiError && error.code === 'document_edit_busy',
      })
    })
  }, [navigate])
  const shortcutKey = doc.sections.filter(section => !section.relevance).map(section => section.unit_id).join('|')
  const shortcutUnits = useMemo(() => shortcutKey ? shortcutKey.split('|') : [], [shortcutKey])
  useEffect(() => {
    viewOf(handle.current)?.dispatch({ effects: setUnitShortcuts.of({
      lessonId,
      units: shortcutUnits,
      navigate: openStudy,
    }) })
  }, [shortcutUnits, lessonId, openStudy, source.key])
  useEffect(() => registerEditorFlush(lessonId, flush), [lessonId, flush])
  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = { flush }
    return () => { actionsRef.current = null }
  }, [actionsRef, flush])

  // Salvataggio dopo una pausa nella scrittura.
  useEffect(() => {
    if (!isDirty(text) || locked) return
    // oxlint-disable-next-line react/set-state-in-effect
    setStatus({ kind: 'pending' })
    const timer = window.setTimeout(() => void save(text).catch(() => undefined), SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
    // persist cambia con il lease: non deve far ripartire l'attesa
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, locked])

  // Lease: rinnovato mentre si scrive, lasciato dopo un po' di quiete o all'uscita.
  useEffect(() => {
    if (!lease) return
    const release = () => void api.DELETE('/api/v1/lessons/{lesson_id}/document/lease', { params: { path: { lesson_id: lessonId }, query: { token: lease } } })
    const renew = window.setInterval(() => {
      void api.POST('/api/v1/lessons/{lesson_id}/document/lease', { params: { path: { lesson_id: lessonId }, query: { token: lease } } })
    }, LEASE_RENEW_MS)
    const idle = window.setTimeout(() => {
      release()
      leaseRef.current = null
      setLease(null)
    }, LEASE_IDLE_MS)
    return () => {
      window.clearInterval(renew)
      window.clearTimeout(idle)
    }
  }, [lease, lessonId, text])
  useEffect(() => {
    if (!lease) return
    // Ricarica o chiusura della scheda: React non smonta, il lease resterebbe a bloccare i job
    // fino alla scadenza. keepalive porta a termine la richiesta anche a pagina chiusa.
    const onPageHide = () => {
      const csrf = readCookie(CSRF_COOKIE)
      void fetch(`/api/v1/lessons/${lessonId}/document/lease?token=${encodeURIComponent(lease)}`, {
        method: 'DELETE', credentials: 'same-origin', keepalive: true, headers: csrf ? { [CSRF_HEADER]: csrf } : {},
      })
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      void api.DELETE('/api/v1/lessons/{lesson_id}/document/lease', { params: { path: { lesson_id: lessonId }, query: { token: lease } } })
    }
  }, [lease, lessonId])

  useEffect(() => {
    onEditingChange?.(lease != null)
  }, [lease, onEditingChange])

  // Uscita con modifiche non salvate: il browser chiede conferma.
  useEffect(() => {
    if (!isDirty(text)) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [text, status, isDirty])

  // Riquadri dell'arricchimento in fondo alle unità.
  const slots = useMemo(() => Object.fromEntries(unitIds.map((id) => {
    const el = window.document.createElement('div')
    el.className = 'rt-enrichment-slot'
    el.dataset.unit = id
    return [id, el]
  })), [unitIds])
  useEffect(() => {
    viewOf(handle.current)?.dispatch({ effects: setSlots.of(slots) })
  }, [slots, source.key])

  const taskSlots = useMemo(() => Object.fromEntries(Object.entries(unitTasks ?? {}).map(([id, state]) => {
    const element = window.document.createElement('span')
    element.className = `rt-unit-task rt-unit-task-${state}`
    return [id, { state, element }]
  })), [unitTasks])
  useEffect(() => {
    viewOf(handle.current)?.dispatch({ effects: setUnitTasks.of(taskSlots) })
  }, [taskSlots, source.key])

  useEffect(() => {
    const view = viewOf(handle.current)
    if (!view) return
    view.dispatch({ effects: setReview.of({ items: reviewItems ?? [], selected: selectedIssueId }) })
    if (selectedIssue) {
      const position = issuePosition(view.state, selectedIssue)
      if (position !== null) view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) })
    }
  }, [reviewItems, selectedIssueId, selectedIssue, source.key])
  useEffect(() => {
    const node = surface.current
    if (!node || !reviewOpen) return
    const select = (event: Event) => {
      const next = new URLSearchParams(params)
      next.set('issue', (event as CustomEvent<string>).detail)
      setParams(next, { replace: true })
    }
    node.addEventListener(ISSUE_EVENT, select)
    return () => node.removeEventListener(ISSUE_EVENT, select)
  }, [reviewOpen, params, setParams])

  useEffect(() => {
    viewOf(handle.current)?.dispatch({ effects: setClassifier.of(classifierUnits ?? []) })
  }, [classifierUnits, source.key])

  useEffect(() => {
    const view = viewOf(handle.current)
    if (!view) return
    const notes = notesPanelOpen ? studyNotes.data ?? [] : []
    view.dispatch({ effects: setStudyNotes.of({ notes, selected: selectedNoteId }) })
    if (selectedNoteId) {
      const selectedNote = notes.find((n) => n.id === selectedNoteId)
      if (selectedNote) {
        const range = noteRange(view.state, selectedNote)
        if (range) view.dispatch({ effects: EditorView.scrollIntoView(range.from, { y: 'center' }) })
      }
    }
  }, [studyNotes.data, selectedNoteId, source.key, notesPanelOpen])

  useEffect(() => {
    const node = surface.current
    if (!node) return
    const select = (event: Event) => {
      const noteId = (event as CustomEvent<number>).detail
      const next = new URLSearchParams(params)
      next.set('panel', 'note')
      next.set('note', String(noteId))
      setParams(next, { replace: true })
    }
    node.addEventListener(STUDY_NOTE_EVENT, select)
    return () => node.removeEventListener(STUDY_NOTE_EVENT, select)
  }, [params, setParams])

  // Clic su un timecode: l'audio parte da lì.
  useEffect(() => {
    const node = surface.current
    if (!node || !hasAudio) return
    const onSeek = (event: Event) => seek((event as CustomEvent<number>).detail)
    node.addEventListener(SEEK_EVENT, onSeek)
    return () => node.removeEventListener(SEEK_EVENT, onSeek)
  }, [seek, hasAudio])

  // "Vai all'unità" (#unit-<id>) o all'immagine (#img-<name>), o tramite evento rt-editor-scroll
  useEffect(() => {
    const scrollToTarget = (target: { unitId?: string | null; imageName?: string | null }, mark = true) => {
      const view = viewOf(handle.current)
      if (!view) return
      view.dispatch({ effects: setLinkedUnit.of(mark ? target.unitId ?? null : null) })
      const docText = view.state.doc.toString()
      if (target.imageName) {
        let pos = docText.indexOf(target.imageName)
        if (pos === -1) pos = docText.indexOf(`assets/images/${target.imageName}`)
        if (pos !== -1) {
          view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
          return
        }
      }
      if (target.unitId) {
        const unit = unitRanges(view.state).find((u) => u.id === target.unitId)
        if (unit) {
          view.dispatch({ effects: EditorView.scrollIntoView(unit.from, { y: 'start', yMargin: 80 }) })
        }
      }
    }

    if (hash.startsWith('#unit-')) {
      const unitId = decodeURIComponent(hash.slice('#unit-'.length))
      scrollToTarget({ unitId }, !routerState?.fromStudy)
    } else if (hash.startsWith('#img-')) {
      const imageName = decodeURIComponent(hash.slice('#img-'.length))
      scrollToTarget({ imageName })
    } else viewOf(handle.current)?.dispatch({ effects: setLinkedUnit.of(null) })

    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ unitId?: string | null; imageName?: string | null }>).detail
      if (detail) scrollToTarget(detail)
    }
    window.addEventListener(EDITOR_SCROLL_EVENT, handler)
    return () => window.removeEventListener(EDITOR_SCROLL_EVENT, handler)
  }, [hash, routerState, source.key])

  // La selezione esplicita resta; senza selezione si usa il paragrafo sotto il clic.
  const selectedBefore = useRef(false)
  const locate: PartLocator = useCallback((event: MouseEvent) => {
    const view = viewOf(handle.current)
    if (!view || !view.dom.contains(event.target as Node)) return null
    const { state } = view
    const sel = state.selection.main
    const lines = state.doc.toString().split('\n')
    const blocks = markdownBlocks(lines, unitIds)
    if (!sel.empty && selectedBefore.current) {
      const text = state.sliceDoc(sel.from, sel.to)
      if (!text.trim()) return null
      const rect = view.coordsAtPos(sel.from) ?? { left: event.clientX, bottom: event.clientY }
      const units = partOfRange(blocks, state.doc.lineAt(sel.from).number - 1, state.doc.lineAt(sel.to).number - 1, unitIds)
      return { text, units, anchor: { x: rect.left, y: rect.bottom }, reviewParts: reviewSelection(state, sel.from, sel.to, unitIds) }
    }
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos == null) return null
    const line = state.doc.lineAt(pos)
    let from = line.from, to = line.to
    const heading = /^(#{1,3})\s/.exec(line.text)
    if (heading) {
      let end = line.number + 1
      const nextHeading = new RegExp(`^#{1,${heading[1].length}}\\s`)
      while (end <= state.doc.lines && !nextHeading.test(state.doc.line(end).text)) end++
      to = state.doc.line(end - 1).to
    } else if (!line.text.trim() || /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(line.text.trim())) {
      const unit = unitRanges(state).find((unit) => unit.from <= pos && unit.to >= pos)
      if (unit) { from = unit.from; to = unit.to }
    } else {
      let first = line.number, last = line.number
      const boundary = (text: string) => !text.trim() || /^#{1,3}\s/.test(text) || /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(text.trim())
      while (first > 1 && !boundary(state.doc.line(first - 1).text)) first--
      while (last < state.doc.lines && !boundary(state.doc.line(last + 1).text)) last++
      from = state.doc.line(first).from
      to = state.doc.line(last).to
    }
    const rect = view.coordsAtPos(line.from) ?? { left: event.clientX, bottom: event.clientY }
    return {
      text: state.sliceDoc(from, to).replace(/^#+\s*/, ''),
      units: partOfRange(blocks, state.doc.lineAt(from).number - 1, state.doc.lineAt(to).number - 1, unitIds),
      anchor: { x: rect.left, y: rect.bottom },
      reviewParts: reviewSelection(state, from, to, unitIds),
    }
  }, [unitIds])

  // Torna all'ultimo testo salvato (l'editor riparte da lì).
  const restore = () => {
    applyRemount(saved.current)
    setExternalUpdate(null)
    setStatus({ kind: 'idle' })
  }
  // Il Markdown com'è adesso, per continuare altrove; poi si ripristina.
  const downloadAndRestore = () => {
    const file = new File([text], `lezione-${lessonId}-modifiche.md`, { type: 'text/markdown;charset=utf-8' })
    saveFile(file)
    restore()
  }

  const goToLine = (lineNo: number) => {
    const view = viewOf(handle.current)
    if (!view) return
    const line = view.state.doc.line(Math.min(Math.max(lineNo, 1), view.state.doc.lines))
    view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true })
    view.focus()
  }

  return (
    <>
      {uploadCount > 0 && <p role="status" className="mb-2 text-meta text-muted-foreground">Carico immagini…</p>}
      {uploadError && <Alert tone="danger" className="mb-2">{uploadError}</Alert>}
      {externalUpdate !== null && (
        <div
          role="status"
          className="mb-2 flex items-center gap-3 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-meta text-muted-foreground"
          data-testid="external-update-notice"
        >
          <span>Il testo è cambiato</span>
          <button
            type="button"
            className={linkButton}
            onClick={() => {
              const next = externalUpdate
              setExternalUpdate(null)
              applyRemount(next)
            }}
          >
            Aggiorna
          </button>
        </div>
      )}
      <EditorStatus
        status={status}
        locked={locked}
        onGoToLine={goToLine}
        onRecover={() => void save(text, true).catch(() => undefined)}
        onRestore={restore}
        onDownloadAndRestore={downloadAndRestore}
      />
      {showToolbar && <EditorToolbar view={editor?.view ?? null} state={editor?.state} shortcuts={shortcuts} readOnly={locked} />}
      <DocumentMenu lessonId={lessonId} unitIds={unitIds} ready={ready} locate={locate} beforeReview={flush} reviewUnavailable={locked ? 'Lavorazione in corso' : null}>
        <div
          ref={surface}
          className="rt-lesson-editor relative"
          data-testid="lesson-document"
          data-active-unit={current ?? ''}
          onMouseDownCapture={(e) => {
            if ((e.target as HTMLElement).closest('.rt-unit-shortcuts')) return
            if (e.altKey || !(e.button === 2 || (e.button === 0 && e.ctrlKey && macCtrlClick()))) return
            selectedBefore.current = !(viewOf(handle.current)?.state.selection.main.empty ?? true)
            // il clic destro non sposta il cursore: niente scorrimento che chiuderebbe il menu
            e.preventDefault()
            e.stopPropagation()
          }}
          onKeyDownCapture={(e) => {
            // Esc toglie il cursore: si torna a leggere e si conclude la sessione di modifica.
            if (e.key === 'Escape') {
              (window.document.activeElement as HTMLElement | null)?.blur()
              if (leaseRef.current || isDirty(viewOf(handle.current)?.state.doc.toString() ?? textRef.current)) {
                void flush().catch(() => undefined)
              }
            }
          }}
        >
          <AtomicCodeMirrorEditor
            documentId={`lesson-${lessonId}-${source.key}`}
            markdownSource={source.markdown}
            onMarkdownChange={(markdown) => { textRef.current = markdown; setText(markdown); onDocumentChange?.(markdown) }}
            editorHandleRef={handle}
            extensions={extensions}
            readOnly={locked}
            blurEditorOnMount={!source.keepFocus}
          />
          {hasAudio && <EditorAudioLines view={editor?.view ?? null} sections={doc.sections} />}
        </div>
      </DocumentMenu>
      <EnrichmentPortals slots={slots} lessonId={lessonId} enabled={ready} />
      {Object.entries(taskSlots).map(([id, task]) => {
        const Icon = task.state === 'done' ? Check : task.state === 'working' ? LoaderCircle : Circle
        const label = task.state === 'done' ? 'Fatta' : task.state === 'working' ? 'In corso' : 'Da fare'
        return createPortal(<span role="img" aria-label={`${id}: ${label}`}><Icon size={16} aria-hidden className={task.state === 'working' ? 'animate-spin' : undefined} /></span>, task.element, id)
      })}
    </>
  )
}

/** Riquadri sopra il testo solo quando richiedono un'azione (sola lettura, incompatibilità, errore). */
function EditorStatus({ status, locked, onGoToLine, onRecover, onRestore, onDownloadAndRestore }: {
  status: Status
  locked: boolean
  onGoToLine: (line: number) => void
  onRecover: () => void
  onRestore: () => void
  onDownloadAndRestore: () => void
}) {
  if (locked) {
    return <div className="mb-3 flex justify-end text-muted-foreground" data-testid="editor-lock">
      <Tooltip content="Sola lettura">{(trigger) => <span tabIndex={0} {...trigger} role="img" aria-label="Sola lettura"><Lock size={16} aria-hidden /></span>}</Tooltip>
    </div>
  }
  if (status.kind === 'invalid') {
    return <Incompatible problems={status.problems} onGoToLine={onGoToLine} onRestore={onRestore} onDownloadAndRestore={onDownloadAndRestore} />
  }
  if (status.kind === 'error') {
    return (
      <p className="mb-3 text-meta text-danger" role="alert" data-testid="editor-error">
        {status.message}
        {status.busy && <Button size="sm" variant="outline" className="ml-2" onClick={onRecover}>Modifica qui</Button>}
      </p>
    )
  }
  return null
}

const linkButton = 'font-semibold text-link underline-offset-2 hover:underline'

/**
 * Modifiche che RT non sa rimettere nella bozza: una riga sola, con Altre info (dove e perché,
 * più le regole del formato), Ripristina e Scarica e ripristina. Finché resta così non salva.
 */
function Incompatible({ problems, onGoToLine, onRestore, onDownloadAndRestore }: {
  problems: Problem[]
  onGoToLine: (line: number) => void
  onRestore: () => void
  onDownloadAndRestore: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mb-3 rounded-md border border-danger/40 px-3 py-2 text-meta" role="alert" data-testid="document-edit-errors">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">Modifiche non compatibili con RT: non le salvo.</span>
        <button type="button" className={linkButton} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Meno info' : 'Altre info'}
        </button>
        <button type="button" className={linkButton} onClick={onRestore}>Ripristina</button>
        <button type="button" className={linkButton} onClick={onDownloadAndRestore}>Scarica e ripristina</button>
      </p>
      {open && (
        <div className="mt-2 flex flex-col gap-2" data-testid="document-edit-help">
          <ul className="flex flex-col gap-0.5">
            {problems.map((p, i) => (
              <li key={`${p.line ?? 'x'}-${i}`}>
                {p.line != null && (
                  <button type="button" className="font-semibold underline" onClick={() => onGoToLine(p.line!)}>Riga {p.line}</button>
                )}
                {p.line != null ? ': ' : ''}
                {p.message}
              </li>
            ))}
          </ul>
          <div className="text-muted-foreground">
            <p>
              RT tiene il testo di ogni unità a parte, legato all'audio e alla scaletta: revisione, recall,
              Studio e arricchimento lavorano per unità. Per questo la struttura del documento non cambia:
            </p>
            <ul className="mt-1 list-disc pl-5">
              <li><code>## 1. Titolo</code> apre una sezione, <code>### 1.1 Titolo</code> un'unità: i livelli dei titoli e i numeri restano quelli; i titoli si possono riscrivere.</li>
              <li>Sezioni e unità non si aggiungono, non si tolgono e non si spostano.</li>
              <li>Sotto il titolo di ogni unità c'è il suo timecode (triplo clic per cambiarlo); non va oltre la durata dell'audio e viene dopo quello dell'unità precedente.</li>
              <li>Il testo sta dentro le unità: sotto il titolo di una sezione vanno solo immagini; un'unità non resta vuota.</li>
              <li>Dentro un'unità il testo è libero: paragrafi, grassetto, elenchi, link, immagini della lezione.</li>
            </ul>
            <p className="mt-1">
              Ripristina torna all'ultima versione salvata. Scarica e ripristina salva il Markdown com'è adesso in un
              file .md, per continuare in un altro editor, e poi ripristina.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
