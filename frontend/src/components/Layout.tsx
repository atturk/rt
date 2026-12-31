import { useSlowChunk } from '@/lib/chunkLoading'
import { clearLastClosedLessonId } from '@/lib/lastClosedLesson'
import { openGuide } from '@/lib/guide'
import { GuideReturnContext, ReturnAddressContext, rememberGuideReturn, rememberReturnAddress, useReturnAddress } from '@/lib/returnAddress'
import { Activity, Archive, Brain, Calendar, List, Loader2, Plus, Settings, type LucideIcon } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Outlet, useLocation, useMatches, useNavigate } from 'react-router'

import { ApiError } from '@/api/client'
import { useMe } from '@/api/hooks'
import { useLiveUpdates } from '@/api/liveUpdates'
import { JobsNavBadge } from '@/components/jobs/JobsNavBadge'
import { useDesktopJobSignals } from '@/components/jobs/useDesktopJobSignals'
import { useOpenedFiles } from '@/lib/useOpenedFiles'
import { PageBody } from '@/components/shell/PageHeader'
import { NewLessonContext, type NewLessonOptions } from '@/components/shell/newLesson'
import { GlobalFileDrop } from '@/components/shell/GlobalFileDrop'
import { fileExtension } from '@/components/shell/globalFileDropUtils'
import { useConverters } from '@/api/converters'
import { Alert } from '@/components/ui/alert'
import { IconButton, IconLink } from '@/components/ui/icon-button'
import { useIsPhone } from '@/lib/phone'
import { useUploadGuard } from '@/lib/uploadQueue'
import { StudyZenContext, ZenContext, RsvpLayoutContext, IRLEN_COLORS, type RsvpLayoutState } from '@/lib/zen'
import { ComponentNoticeDot, UpdateNoticeDot } from '@/components/settings/UpdateNoticeDot'
import { useSettings } from '@/api/settings'
import { isSetupIncomplete } from '@/lib/setup'
import { useUpdateNotice } from '@/components/settings/useAppUpdate'
import { cn } from '@/lib/utils'
import { DAILY_REVIEW_PREFERENCE, usePreference } from '@/lib/preferences'
import { PauseAlarm } from '@/components/study/PauseAlarm'

// Il riquadro di Salva/Condividi serve solo dopo un'esportazione: fuori dal JavaScript iniziale.
// Il promemoria Supporta RT compare di rado: caricato a parte, fuori dal JavaScript iniziale.
const SupportRailButton = lazy(() => import('@/components/shell/SupportRailButton').then((m) => ({ default: m.SupportRailButton })))
const FileStatusBar = lazy(() => import('@/components/ui/file-status').then((m) => ({ default: m.FileStatusBar })))
const BackupDialog = lazy(() => import('@/components/shell/BackupDialog').then((m) => ({ default: m.BackupDialog })))

// Il popup si scarica quando lo si apre: non serve per mostrare la prima pagina.
const NewLessonDialog = lazy(() => import('@/components/lessons/NewLessonDialog').then((m) => ({ default: m.NewLessonDialog })))
const ImageViewer = lazy(() => import('@/components/images/ImageViewer').then((m) => ({ default: m.ImageViewer })))
const ImageContextMenu = lazy(() => import('@/components/images/ImageContextMenu').then((m) => ({ default: m.ImageContextMenu })))

type Section = { to: string; label: string; icon: LucideIcon; match: (path: string) => boolean; badge?: 'jobs' | 'settings' }

const DAILY_REVIEW: Section = {
  to: '/recall/oggi',
  label: 'Ripasso di oggi',
  icon: Brain,
  match: (path) => /^\/recall\/oggi(\/|$)/.test(path),
}
const LESSONS: Section = {
  to: '/',
  label: 'Lezioni',
  icon: List,
  match: (path) => path === '/' || (!DAILY_REVIEW.match(path) && /^\/(lezioni|studio|recall|review|immagini|arricchimento)(\/|$)/.test(path)),
}
const CALENDAR: Section = {
  to: '/calendario',
  label: 'Calendario',
  icon: Calendar,
  match: (path) => /^\/calendario(\/|$)/.test(path),
}
const ARCHIVE: Section = {
  to: '/archivio',
  label: 'Archivio delle fonti',
  icon: Archive,
  match: (path) => /^\/archivio(\/|$)/.test(path),
}
const JOBS: Section = { to: '/job', label: 'Lavorazioni', icon: Activity, match: (path) => /^\/(job|importa)(\/|$)/.test(path), badge: 'jobs' }
const SETTINGS: Section = { to: '/impostazioni', label: 'Impostazioni', icon: Settings, match: (path) => /^\/(impostazioni|bot)(\/|$)/.test(path), badge: 'settings' }

function SettingsBadge() {
  const { notice } = useUpdateNotice()
  const settings = useSettings()
  if (notice) return <UpdateNoticeDot className="ring-2 ring-background" />
  // Configurazione guidata da completare (chiave o modelli mancanti): pallino arancione.
  if (isSetupIncomplete(settings.data)) return <span role="img" aria-label="Configurazione da completare" data-testid="setup-notice-dot" className="inline-block size-2.5 rounded-full bg-warning ring-2 ring-background" />
  return <ComponentNoticeDot className="ring-2 ring-background" />
}

function Badge({ kind }: { kind: 'jobs' | 'settings' }) {
  return (
    <span className="pointer-events-none absolute -right-1 -top-1">
      {kind === 'jobs' ? <JobsNavBadge /> : <SettingsBadge />}
    </span>
  )
}

function NavItem({ section, path, side, variant }: { section: Section; path: string; side: 'right' | 'top'; variant: 'rail' | 'ghost' }) {
  const active = section.match(path)
  const returnAddress = useReturnAddress()
  const target =
    active && (section === JOBS || section === SETTINGS)
      ? returnAddress
      : section.to
  return (
    <IconLink
      to={target}
      label={section.label}
      icon={section.icon}
      side={side}
      variant={variant}
      active={active}
      badge={section.badge ? <Badge kind={section.badge} /> : undefined}
    />
  )
}

export function Layout() {
  useUploadGuard()
  const [dailyReview] = usePreference(DAILY_REVIEW_PREFERENCE, true)
  // Chiede subito se c'è un convertitore di slide: il controllo dei .pptx trascinati (nella
  // finestra Nuova lezione, caricata a parte) trova già la risposta.
  useConverters()
  const studyZen = useState(false)
  const [rsvp, setRsvp] = useState<RsvpLayoutState>({ active: false, tint: null })
  const [zen, setZen] = useState<RsvpLayoutState>({ active: false, tint: null })
  const layout = rsvp.active ? rsvp : zen
  useEffect(() => {
    if (!layout.active || !layout.tint) return
    const existing = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    const meta = existing ?? document.createElement('meta')
    const previous = meta.getAttribute('content')
    meta.name = 'theme-color'
    meta.content = IRLEN_COLORS[layout.tint]
    if (!existing) document.head.append(meta)
    return () => {
      if (!existing) meta.remove()
      else if (previous === null) meta.removeAttribute('content')
      else meta.content = previous
    }
  }, [layout.active, layout.tint])
  const me = useMe()
  const location = useLocation()
  const matches = useMatches()
  const [returnAddress, setReturnAddress] = useState('/')
  const [guideReturn, setGuideReturn] = useState('/')
  useEffect(() => {
    // L'indirizzo vive solo nella sessione di navigazione: una ricarica usa Lezioni.
    // oxlint-disable-next-line react/set-state-in-effect
    setReturnAddress(previous => rememberReturnAddress(previous, location))
    // oxlint-disable-next-line react/set-state-in-effect
    setGuideReturn(previous => rememberGuideReturn(previous, location))
    if (
      location.pathname !== '/' &&
      location.pathname !== '/lezioni' &&
      !/^\/lezioni\/\d+/.test(location.pathname)
    ) {
      clearLastClosedLessonId()
    }
  }, [location])
  const [newLessonOptions, setNewLessonOptions] = useState<NewLessonOptions | null>(null)
  const openNewLesson = useCallback((options?: NewLessonOptions | unknown) => {
    if (options && typeof options === 'object' && ('nativeEvent' in options || 'preventDefault' in options)) {
      setNewLessonOptions({})
    } else {
      setNewLessonOptions((options as NewLessonOptions) ?? {})
    }
  }, [])
  const closeNewLesson = useCallback(() => setNewLessonOptions(null), [])
  const phone = useIsPhone()
  const navigate = useNavigate()
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'F1' ||
        ((e.metaKey || e.ctrlKey) && (e.key === '?' || (e.shiftKey && e.key === '/')))
      ) {
        e.preventDefault()
        openGuide('', navigate)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    // Il menu Aiuto nativo naviga dentro l'app (senza ricaricare): così «Indietro» della guida
    // sa da quale pagina si è entrati.
    window.rtNavigate = (to: string) => navigate(to)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      delete window.rtNavigate
    }
  }, [navigate])
  // Un solo canale live per tutta la pagina, aperto dopo l'accesso.
  useLiveUpdates(me.isSuccess)
  useDesktopJobSignals()
  const { error: openedFileError, clearError: clearOpenedFileError } = useOpenedFiles(openNewLesson)
  const [dropError, setDropError] = useState<string | null>(null)
  const handleGlobalDrop = useCallback(async (files: File[]) => {
    setDropError(null)
    const lessonFiles: File[] = []
    for (const file of files) {
      const ext = fileExtension(file)
      if (ext === '.rtdb') {
        setDropError('Per importare una collezione .rtdb, fai doppio clic sul file oppure usa Impostazioni › Avanzate › Importa.')
      } else if (ext === '.rtcal') {
        try {
          const text = await file.text()
          const data: unknown = JSON.parse(text)
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('File non valido')
          }
          navigate('/impostazioni/materie-calendario', {
            state: { importCalendarFile: { name: file.name, data: data as Record<string, unknown> } },
          })
        } catch {
          setDropError(`Impossibile leggere l'orario da ${file.name}.`)
        }
      } else {
        lessonFiles.push(file)
      }
    }
    if (lessonFiles.length > 0) {
      openNewLesson({ initialFiles: lessonFiles })
    }
  }, [navigate, openNewLesson])

  if (me.isError && me.error instanceof ApiError && me.error.status === 401) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }
  if (me.isPending) {
    return <p className="p-8 text-sm text-muted-foreground">Carico…</p>
  }
  if (me.isError) {
    return (
      <p role="alert" className="p-8 text-sm text-danger">
        {me.error.message}
      </p>
    )
  }

  // Le pagine del design 4.2 hanno la loro intestazione e vanno a tutta larghezza (handle.bare);
  // le altre restano nei margini di prima.
  const bare = matches.some((m) => (m.handle as { bare?: boolean } | undefined)?.bare)
  const path = location.pathname

  if (path.startsWith('/app/') || path.endsWith('/stampa')) {
    return (
      <main className="min-h-dvh bg-background">
        <Suspense fallback={null}>
          <Outlet />
        </Suspense>
      </main>
    )
  }
  return (
    <ReturnAddressContext value={returnAddress}><GuideReturnContext value={guideReturn}><StudyZenContext value={studyZen}><RsvpLayoutContext value={setRsvp}><ZenContext value={setZen}><NewLessonContext value={openNewLesson}>
      <PauseAlarm />
      <div className="rt-layout flex min-h-dvh bg-background" data-rsvp={rsvp.active || undefined} data-zen={zen.active || undefined} data-tint={layout.active ? layout.tint ?? undefined : undefined}>
        {!phone && <nav
          aria-label="Navigazione" aria-hidden={layout.active || undefined} inert={layout.active || undefined}
          className="sticky top-0 hidden h-dvh w-(--rail-width) shrink-0 flex-col items-center gap-1.5 border-r bg-background py-3 md:flex"
        >
          <IconButton label="Nuova lezione" icon={Plus} side="right" variant="solid" onClick={() => openNewLesson()} aria-haspopup="dialog" />
          <div className="h-2" aria-hidden />
          <NavItem section={LESSONS} path={path} side="right" variant="rail" />
          <NavItem section={CALENDAR} path={path} side="right" variant="rail" />
          {dailyReview !== false && <NavItem section={DAILY_REVIEW} path={path} side="right" variant="rail" />}
          <NavItem section={ARCHIVE} path={path} side="right" variant="rail" />
          <div className="flex-1" aria-hidden />
          <Suspense fallback={null}><SupportRailButton /></Suspense>
          <NavItem section={JOBS} path={path} side="right" variant="rail" />
          <NavItem section={SETTINGS} path={path} side="right" variant="rail" />
        </nav>}

        <div className={cn('flex min-w-0 flex-1 flex-col', 'max-md:pb-[calc(64px+env(safe-area-inset-bottom))]')}>
          <main className="flex min-w-0 flex-1 flex-col">
            {/* Le pagine arrivano in chunk separati (routes/index.tsx): mentre si scarica il
                primo si vede questo; cambiando pagina resta quella vecchia finché la nuova è pronta. */}
            <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Carico…</p>}>
              {bare ? <Outlet /> : <PageBody><Outlet /></PageBody>}
            </Suspense>
            <SlowChunkNotice />
          </main>
        </div>

        {/* Telefono: navigazione in basso. */}
        {phone && <nav
          aria-label="Navigazione" aria-hidden={layout.active || undefined} inert={layout.active || undefined}
          className="fixed inset-x-0 bottom-0 z-50 flex min-h-16 items-center justify-around border-t bg-background pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:hidden"
        >
          {[LESSONS, CALENDAR, DAILY_REVIEW, ARCHIVE, JOBS, SETTINGS].filter(section => section !== DAILY_REVIEW || dailyReview !== false).map((section) => (
            <NavItem key={section.to} section={section} path={path} side="top" variant="ghost" />
          ))}
        </nav>}
      </div>
      {/* Non lazy: il velo deve rispondere anche al primo trascinamento subito dopo l'avvio. */}
      <GlobalFileDrop
        disabled={!!newLessonOptions}
        onDropFiles={(files) => { void handleGlobalDrop(files) }}
      />
      <Suspense fallback={null}><ImageViewer /></Suspense>
      <Suspense fallback={null}><ImageContextMenu /></Suspense>
      <Suspense fallback={null}><BackupDialog /></Suspense>
      <Suspense fallback={null}><FileStatusBar /></Suspense>
      {(openedFileError || dropError) && (
        <div className="fixed bottom-4 right-4 z-50 max-w-md">
          <Alert tone="danger" className="flex items-center justify-between gap-2">
            <span>{openedFileError || dropError}</span>
            <button
              type="button"
              onClick={() => { clearOpenedFileError(); setDropError(null) }}
              className="text-xs underline hover:no-underline"
            >
              Chiudi
            </button>
          </Alert>
        </div>
      )}
      {newLessonOptions && (
        <Suspense fallback={null}>
          <NewLessonDialog
            open
            onClose={closeNewLesson}
            initialDate={newLessonOptions.date}
            initialSlotKey={newLessonOptions.slotKey}
            initialFiles={newLessonOptions.initialFiles}
          />
        </Suspense>
      )}
    </NewLessonContext></ZenContext></RsvpLayoutContext></StudyZenContext></GuideReturnContext></ReturnAddressContext>
  )
}

/** Cambio pagina con la rete lenta: la pagina vecchia resta, ma si vede che la nuova arriva. */
function SlowChunkNotice() {
  const slow = useSlowChunk()
  if (!slow) return null
  return (
    <div
      role="status"
      className="pointer-events-none fixed left-1/2 top-3 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-meta text-muted-foreground shadow-sm"
      data-testid="slow-chunk"
    >
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      Carico…
    </div>
  )
}
