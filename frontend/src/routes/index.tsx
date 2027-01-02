import { lazy, Suspense, type ComponentType } from 'react'
import { Navigate, Outlet, useLocation, useParams, useSearchParams, type RouteObject } from 'react-router'

import { Layout } from '@/components/Layout'
import { RouteError } from '@/components/shell/RouteError'
import { trackChunk } from '@/lib/chunkLoading'
import { SETTINGS_REDIRECTS } from '@/lib/settings'
import { chosenReviewPath, lessonAnswersPath, lessonsReviewPath } from '@/lib/reviewPaths'
import { useTheme } from '@/lib/theme'
import { SetupGate } from './setupGate'
import type { Area } from './types'

/**
 * Le pagine di ogni area stanno in routes/<area>.tsx e si caricano solo quando servono (un
 * chunk per area, React.lazy): qui restano le rotte, che servono subito. Il menu (design 4.2)
 * ha solo Nuova lezione, Lezioni, Job in corso e Impostazioni (components/Layout.tsx): le altre
 * pagine restano raggiungibili dall'URL e dai link nelle pagine. `handle.bare` = pagina con la
 * sua intestazione a tutta larghezza (design 4.2).
 * Il layout si mostra senza aspettare il chunk: l'attesa è il Suspense attorno al suo Outlet.
 */
function page<M>(load: () => Promise<M>, pick: (module: M) => ComponentType): ComponentType {
  return lazy(async () => {
    const module = await trackChunk(load())
    // Pezzo non arrivato: main.tsx sta ricaricando la pagina e l'import risolve a vuoto. Si resta in caricamento.
    if (module === undefined) return new Promise<never>(() => {})
    return { default: pick(module) }
  })
}

const lessons = () => import('./lessons')
const jobs = () => import('./jobs')
const recall = () => import('./recall')
const settings = () => import('./settings')
const calendar = () => import('./calendar')
const guide = () => import('./guide')

const bare = { bare: true }

function SettingsLegacyRedirect({ section }: { section: string }) {
  const { search, hash, state } = useLocation()
  return <Navigate to={`/impostazioni/${section}${search}${hash}`} state={state} replace />
}

function PersonalPreferences() {
  useTheme()
  return <Outlet />
}

function RedirectSubjectRecall() {
  const { materia } = useParams()
  return <Navigate to={materia ? `/?materia=${encodeURIComponent(materia)}` : '/'} replace />
}

function RedirectQuestions({ answers = false }: { answers?: boolean }) {
  const { lessonId, questionId, ids } = useParams()
  const [params] = useSearchParams()
  const chosen = questionId ? [questionId] : (params.get('domande') ?? '').split(',').filter(Boolean)
  const to = lessonId && chosen.length ? chosenReviewPath(chosen.map(id => `${lessonId}:${id}`))
    : answers ? lessonAnswersPath(Number(lessonId)) : lessonsReviewPath((ids ?? lessonId ?? '').split(',').map(Number))
  return <Navigate to={to} replace />
}

/** Le pagine tolte della lezione aprono il pannello corrispondente; restano gli altri parametri (es. ?issue=). */
function RedirectLessonPanel({ panel }: { panel: string }) {
  const { lessonId } = useParams()
  const { search, hash } = useLocation()
  const query = new URLSearchParams(search)
  query.set('panel', panel)
  return <Navigate to={`/lezioni/${lessonId}?${query}${hash}`} replace />
}

function RedirectLesson() {
  const { lessonId } = useParams()
  const { search, hash } = useLocation()
  return <Navigate to={`/lezioni/${lessonId}${search}${hash}`} replace />
}

const lessonsArea: Area = {
  routes: [
    { index: true, Component: page(lessons, (m) => m.DashboardPage), handle: bare },
    { path: 'archivio', Component: page(() => import('@/components/archive/ArchivePage'), (m) => m.ArchivePage), handle: bare },
    { path: 'esporta', Component: page(() => import('@/components/export/ExportPage'), (m) => m.ExportPage), handle: bare },
    { path: 'lezioni', element: <Navigate to="/" replace /> },
    { path: 'lezioni/nuova/:jobId', Component: page(lessons, (m) => m.NewLessonPage), handle: bare },
    { path: 'lezioni/:lessonId', Component: page(lessons, (m) => m.LessonPage), handle: bare },
    { path: 'lezioni/:lessonId/stampa', Component: page(lessons, (m) => m.PrintLessonPage), handle: bare },
    { path: 'lezioni/:lessonId/rilevanza', element: <RedirectLessonPanel panel="classificatore" /> },
    { path: 'lezioni/:lessonId/relevance', element: <RedirectLessonPanel panel="classificatore" /> },
  ],
}

const jobsArea: Area = {
  routes: [
    { path: 'importa', element: <Navigate to="/" replace /> },
    { path: 'job', Component: page(jobs, (m) => m.JobsPage), handle: bare },
    { path: 'job/:jobId', Component: page(jobs, (m) => m.JobPage), handle: bare },
    { path: 'lezioni/:lessonId/outline', element: <RedirectLesson /> },
  ],
}

// Studio (design 4.2, schermate 05 e 06): dalle righe di Lezioni e dalla lezione.
const study = () => import('./study')
const studyArea: Area = {
  routes: [
    { path: 'studio/lezione/:lessonId', Component: page(study, (m) => m.StudyLessonPage), handle: bare },
    { path: 'lavagna/:lessonId', Component: page(() => import('@/components/board/BoardPage'), (m) => m.BoardPage), handle: bare },
  ],
}

const reviewsArea: Area = {
  routes: [{ path: 'review', element: <Navigate to="/" replace /> }],
}

const reviewArea: Area = {
  routes: [{ path: 'lezioni/:lessonId/revisione', element: <RedirectLessonPanel panel="verifica" /> }],
}

const recallArea: Area = {
  routes: [
    { path: 'recall', element: <Navigate to="/" replace /> },
    { path: 'recall/materie', element: <Navigate to="/" replace /> },
    { path: 'recall/materie/:materia', element: <RedirectSubjectRecall /> },
    { path: 'recall/giorno', element: <Navigate to="/" replace /> },
    { path: 'recall/giorno/:day', element: <Navigate to="/" replace /> },
    { path: 'domande', Component: page(recall, (m) => m.QuestionsPage), handle: bare },
    // Indirizzi di prima della pagina unica: segnalibri e link già salvati.
    { path: 'recall/oggi', element: <Navigate to="/domande" replace /> },
    { path: 'recall/oggi/:lessonId/:questionId', element: <RedirectQuestions /> },
    { path: 'recall/selezione/:ids', element: <RedirectQuestions /> },
    { path: 'lezioni/:lessonId/recall', element: <RedirectQuestions /> },
    { path: 'lezioni/:lessonId/sessione', element: <RedirectQuestions /> },
    { path: 'lezioni/:lessonId/risposte', element: <RedirectQuestions answers /> },
    { path: 'lezioni/:lessonId/recall/domande', element: <RedirectLessonPanel panel="domande" /> },
  ],
}

const imagesArea: Area = {
  routes: [
    { path: 'arricchimento', element: <Navigate to="/" replace /> },
    { path: 'lezioni/:lessonId/arricchimento', element: <RedirectLessonPanel panel="arricchimento" /> },
    { path: 'immagini', element: <Navigate to="/" replace /> },
    { path: 'lezioni/:lessonId/immagini', element: <RedirectLessonPanel panel="arricchimento" /> },
  ],
}

const settingsArea: Area = {
  routes: [
    { path: 'impostazioni/configurazione', Component: page(settings, (m) => m.SetupWizardPage) },
    { path: 'impostazioni/telegram/collega', Component: page(settings, (m) => m.TelegramConnectPage) },
    {
      path: 'impostazioni',
      Component: page(settings, (m) => m.SettingsLayout),
      handle: bare,
      children: [
        { index: true, Component: page(settings, (m) => m.SettingsIndexPage) },
        { path: 'aspetto', Component: page(settings, (m) => m.AppearanceSettingsPage) },
        { path: 'domande', Component: page(settings, (m) => m.QuestionsSettingsPage) },
        { path: 'materie-calendario', Component: page(settings, (m) => m.SubjectsCalendarSettingsPage) },
        { path: 'editor', Component: page(settings, (m) => m.EditorSettingsPage) },
        { path: 'lavorazione', Component: page(settings, (m) => m.ProcessingSettingsPage) },
        { path: 'modelli-connessioni', Component: page(settings, (m) => m.ModelsSettingsPage) },
        { path: 'telegram', Component: page(settings, (m) => m.TelegramSettingsPage) },
        { path: 'accesso', Component: page(settings, (m) => m.DeviceSettingsPage) },
        { path: 'info-aggiornamenti', Component: page(settings, (m) => m.InfoSettingsPage) },
        { path: 'avanzate', Component: page(settings, (m) => m.AvanzateSettingsPage) },
        { path: 'feedback', Component: page(settings, (m) => m.FeedbackSettingsPage) },
        { path: 'supporta', Component: page(settings, (m) => m.SupportSettingsPage) },
        { path: 'guida', element: <Navigate to="/guida" replace /> },
        ...Object.entries(SETTINGS_REDIRECTS).map(([path, section]) => ({ path, element: <SettingsLegacyRedirect section={section} /> })),
      ],
    },
    { path: 'bot', element: <SettingsLegacyRedirect section="telegram" /> },
    ...Object.entries({ chiavi: 'modelli-connessioni', costi: 'modelli-connessioni', 'ricerca-web': 'lavorazione', decisioni: 'modelli-connessioni', info: 'info-aggiornamenti' }).map(([path, section]) => ({ path, element: <SettingsLegacyRedirect section={section} /> })),
  ],
}

const calendarArea: Area = {
  routes: [{ path: 'calendario', Component: page(calendar, (m) => m.CalendarPage), handle: bare }],
}

const guideArea: Area = {
  routes: [
    { path: 'guida', Component: page(guide, (m) => m.GuidePage), handle: bare },
    { path: 'guida/:pagina', Component: page(guide, (m) => m.GuidePage), handle: bare },
  ],
}

const permissionsArea: Area = {
  routes: [
    { path: 'permessi', Component: page(() => import('./permissions'), (m) => m.PermissionsPage), handle: bare },
  ],
}

export const areas: Area[] = [lessonsArea, calendarArea, studyArea, jobsArea, reviewsArea, reviewArea, recallArea, imagesArea, settingsArea, guideArea, permissionsArea]

const LoginPage = page(() => import('./auth'), (m) => m.LoginPage)
const GuideWindowPage = page(guide, (m) => m.GuideWindowPage)

export const routes: RouteObject[] = [
  {
    path: '/login',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="p-8 text-sm text-muted-foreground">Carico…</p>}>
        <LoginPage />
      </Suspense>
    ),
  },
  {
    path: '/aiuto',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Carico…</p>}>
        <GuideWindowPage />
      </Suspense>
    ),
  },
  {
    path: '/aiuto/:pagina',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Carico…</p>}>
        <GuideWindowPage />
      </Suspense>
    ),
  },
  {
    path: '/',
    element: <Layout />,
    errorElement: <RouteError />,
    // SetupGate porta alla configurazione guidata se il backend segnala setup_required (RT4-F5).
    // L'errore di una pagina resta dentro il Layout: il menu rimane usabile.
    children: [{ element: <PersonalPreferences />, errorElement: <RouteError />, children: [{ element: <SetupGate />, children: areas.flatMap((a) => a.routes) }] }],
  },
  { path: '*', element: <NotFound /> },
]

function NotFound() {
  return (
    <main className="p-8 text-sm">
      Pagina non trovata. <a href="/" className="underline">Torna alle lezioni</a>
    </main>
  )
}
