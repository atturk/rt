import { useReturnAddress } from '@/lib/returnAddress'
import {
  BookOpen,
  Bug,
  CalendarDays,
  ChevronRight,
  CircleHelp,
  Heart,
  Info,
  Keyboard,
  LogOut,
  Palette,
  PanelRight,
  Search,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Wand2,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, type To } from 'react-router'

import { api, errorMessage, unwrap } from '@/api/client'
import { useLessons, useLogout } from '@/api/hooks'
import { useSettings, useSystemInfo, type Settings } from '@/api/settings'
import { DeviceAccessSection } from '@/components/settings/device-access'
import { ComponentsSection } from '@/components/settings/components'
import { CloseActionSection, StartAtLoginSection, TranscriptionSection } from '@/components/settings/general'
import { NotificationsCard, TelegramConnectScreen, TelegramSection } from '@/components/settings/telegram'
import { InfoSection } from '@/components/settings/info'
import { AvanzateSection } from '@/components/settings/advanced'
import { ComponentNoticeDot, UpdateNoticeDot } from '@/components/settings/UpdateNoticeDot'
import { SetupIncompleteNotice } from '@/components/settings/SetupIncompleteNotice'
import { useComponentNotice } from '@/components/settings/useComponentNotice'
import { ConnectionsSection, DecisionModelSection, PhasesSection, PromptEditorSection, RoutesSection } from '@/components/settings/models'
import { AppearanceSection, OutlineSettingsSection, SourceDefaultsSection, SpeedSection, SpendLimitSection } from '@/components/settings/preferences'
import { ClassifierSettingsSection } from '@/components/settings/classifier'
import { EnrichmentSettingsSection } from '@/components/settings/enrichment'
import { QuestionsSettingsSection } from '@/components/settings/questions'
import { SubjectsCalendarSection } from '@/components/settings/subjects'
import { EditorShortcutsSection } from '@/components/settings/shortcuts'
import { SetupWizard } from '@/components/settings/wizard'
import { CloudSection } from '@/components/settings/cloud'
export { FeedbackSettingsPage } from '@/components/settings/feedback'
export { SupportSettingsPage } from '@/components/settings/support'
import { PageBody, PageHeader } from '@/components/shell/PageHeader'
import { Alert } from '@/components/ui/alert'
import { IconButton, IconLink } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { openGuide } from '@/lib/guide'
import { normalizeText } from '@/lib/lessonSearch'
import { useIsPhone } from '@/lib/phone'
import { cn } from '@/lib/utils'
import { isAppWindow, isDesktopApp } from '@/lib/zoom'
import { revealSetting, screenAddress, SCREEN_ENTRIES, SCREENS, searchSettings, SETTINGS_ENTRIES, type SettingsEntry } from '@/lib/settingsSearch'
import { editorCommands } from '@/components/lesson/markdownShortcuts'
import { SettingsDisclosure, SettingsGroup, SettingsPage, SettingsRow } from '@/components/settings/ui'
import { SETUP_PATH } from './setupGate'

export { SETUP_PATH, SetupGate } from './setupGate'

export { SETTINGS_SECTIONS, SETTINGS_REDIRECTS } from '@/lib/settings'
import { SETTINGS_SECTIONS } from '@/lib/settings'

const SECTION_ICONS: Record<(typeof SETTINGS_SECTIONS)[number]['path'], LucideIcon> = {
  aspetto: Palette,
  domande: CircleHelp,
  'materie-calendario': CalendarDays,
  editor: Keyboard,
  lavorazione: SlidersHorizontal,
  'modelli-connessioni': Sparkles,
  telegram: Send,
  accesso: Smartphone,
  'info-aggiornamenti': Info,
  avanzate: Wrench,
}

export function SettingsRedirect({ section }: { section: string }) {
  const { search, hash, state } = useLocation()
  return <Navigate to={`/impostazioni/${section}${search}${hash}`} state={state} replace />
}

function WithSettings({ children }: { children: (settings: Settings) => ReactNode }) {
  const settings = useSettings()
  if (settings.isPending) return <p className="text-body text-muted-foreground">Carico le impostazioni…</p>
  if (settings.isError) return <Alert tone="danger">{errorMessage(settings.error)}</Alert>
  return <>{children(settings.data)}</>
}

/** Voci di questo dispositivo, più quelle che dipendono dai dati: scorciatoie e fasi dei modelli. */
function useSettingsEntries(): SettingsEntry[] {
  const phases = useSettings().data?.phases
  return useMemo(() => {
    const app = isAppWindow(), desktop = isDesktopApp()
    const here = { app, desktop, web: !desktop, mac: app && /Mac/i.test(navigator.platform || navigator.userAgent) }
    return [
      ...SETTINGS_ENTRIES.filter((entry) => !entry.place || here[entry.place]),
      ...editorCommands.filter((command) => command.personalizzabile !== false).map((command): SettingsEntry => ({
        section: 'editor', label: command.etichetta, anchor: `scorciatoie-${command.gruppo.toLowerCase()}`, words: `scorciatoia tasti ${command.gruppo}`,
      })),
      ...(phases ?? []).map((phase): SettingsEntry => ({
        section: 'modelli-connessioni', label: phase.label, anchor: 'fasi', words: 'modello fase',
      })),
    ]
  }, [phases])
}

const sectionName = (path: string) => SETTINGS_SECTIONS.find((s) => s.path === path)?.label ?? ''

/** Arrivando da un risultato della ricerca porta alla voce scelta. */
function RevealFoundSetting() {
  const { key, state, hash } = useLocation()
  const label = (state as { voce?: string } | null)?.voce
  useEffect(() => (label ? revealSetting(label, decodeURIComponent(hash.slice(1)) || undefined) : undefined), [key, label, hash])
  return null
}

export function SettingsLayout() {
  const returnAddress = useReturnAddress()
  const navigate = useNavigate()
  const phone = useIsPhone()
  const info = useSystemInfo().data
  const [query, setQuery] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const allEntries = useSettingsEntries()
  const { pathname, hash } = useLocation()
  const index = pathname === '/impostazioni'
  const targets: Record<string, string> = { telegram: 'telegram', cartella: 'info-aggiornamenti', 'job-paralleli': 'lavorazione', trascrizione: 'lavorazione', componenti: 'lavorazione', presentazioni: 'lavorazione', preferenze: 'aspetto' }
  if (index && targets[hash.slice(1)]) return <SettingsRedirect section={targets[hash.slice(1)]} />
  const isSupport = pathname === '/impostazioni/supporta'
  const isFeedback = pathname === '/impostazioni/feedback'
  const current = SETTINGS_SECTIONS.find(s => pathname === `/impostazioni/${s.path}`) ?? SETTINGS_SECTIONS[0]
  const sectionLabel = isSupport ? 'Supporta RT' : isFeedback ? 'Bug e feedback' : current.label
  const terms = normalizeText(query).trim().split(/\s+/).filter(Boolean)
  const matches = (label: string, description: string) => {
    const text = normalizeText(`${label} ${description}`)
    return terms.every(term => text.includes(term))
  }
  const entries = searchSettings(query, allEntries, sectionName)
  const sections = SETTINGS_SECTIONS.filter(s => matches(s.label, s.description) || entries.some(e => e.section === s.path))
  const screens = useScreenResults(query, terms)
  const showGuide = matches('Guida', 'Manuale e argomenti')
  const showFeedback = (info?.feedback_bug_url || info?.feedback_feature_url) && matches('Bug e feedback', 'Segnala un problema o un’idea')
  const showSupport = (info?.donazioni_url || info?.community_discord_url) && matches('Supporta RT', 'Donazioni e community')
  const clearSearch = () => {
    setQuery('')
    searchInput.current?.focus()
  }
  return <>
    <RevealFoundSetting />
    <PageHeader title={phone && !index ? sectionLabel : 'Impostazioni'} back={phone && !index ? { to: '/impostazioni', label: 'Impostazioni' } : { to: returnAddress, label: 'Indietro' }} />
    <PageBody className="md:px-5">
      <SetupIncompleteNotice className="mb-5" text="Mancano ancora la chiave e i modelli: senza, RT non può elaborare le lezioni nuove." />
      <div className="flex min-w-0 gap-8">
        {(!phone || index) && <nav aria-label="Sezioni delle impostazioni" className={cn('shrink-0', phone ? 'w-full' : 'sticky top-20 h-fit max-h-[calc(100vh-6rem)] w-64 overflow-y-auto flex flex-col gap-0.5')}>
          <div role="search" className={cn('bg-background px-1 pb-2 pt-1', !phone && 'sticky top-0 z-10')}>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input ref={searchInput} type="search" aria-label="Cerca impostazioni" placeholder="Cerca impostazioni…"
                value={query} onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !query) return
                  event.preventDefault()
                  clearSearch()
                }}
                className="pl-9 pr-9 placeholder:text-muted-foreground max-md:h-11 max-md:text-base [&::-webkit-search-cancel-button]:hidden"
              />
              {query && <button type="button" aria-label="Cancella ricerca" onClick={clearSearch}
                className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                <X className="size-4" aria-hidden />
              </button>}
            </div>
          </div>
          {sections.map((s) => {
            const Icon = SECTION_ICONS[s.path]
            const targetTo = `/impostazioni/${s.path}`
            const found = entries.filter((entry) => entry.section === s.path)
            return (
              <Fragment key={s.path}>
              <NavLink
                to={targetTo}
                className={({ isActive }) =>
                  cn(
                    'flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-body transition-colors',
                    phone ? 'border-b py-3' : '',
                    (isActive || (!phone && index && s.path === 'aspetto'))
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground',
                  )
                }
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0">
                    {s.label}
                    {phone && !terms.length && <span className="mt-1 block text-meta font-normal text-muted-foreground">{s.description}</span>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {s.path === 'lavorazione' && <ComponentNoticeDot />}
                  {s.path === 'info-aggiornamenti' && <UpdateNoticeDot />}
                  {phone && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                </span>
              </NavLink>
              {found.length > 0 && (
                <FoundEntries name={s.label} entries={found.map((entry) => ({
                  key: `${entry.anchor}:${entry.label}`, label: entry.label, to: { pathname: targetTo, hash: entry.anchor ? `#${entry.anchor}` : '' },
                }))} />
              )}
              </Fragment>
            )
          })}
          <ScreenResults screens={screens} />
          {showGuide && <Link
            to="/guida"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              e.preventDefault()
              openGuide('', navigate)
            }}
            className={cn(
              'flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-body text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground',
              phone ? 'border-b py-3' : '',
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">
                Guida
                {phone && <span className="mt-1 block text-meta font-normal text-muted-foreground">Manuale e argomenti</span>}
              </span>
            </span>
            {phone && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          </Link>}
          {showFeedback && <FeedbackNavLink phone={phone} />}
          {showSupport && <SupportButton />}
          {sections.length === 0 && screens.length === 0 && !showGuide && !showFeedback && !showSupport && (
            <p role="status" className="px-3 py-2.5 text-meta text-muted-foreground">Nessuna impostazione trovata.</p>
          )}
        </nav>}
        {(!phone || !index) && <div className="min-w-0 flex-1">
          <Outlet />
        </div>}
      </div>
    </PageBody>
  </>
}

/** Impostazioni che stanno nelle schermate: il risultato apre la schermata con il pannello già aperto. */
function useScreenResults(query: string, terms: string[]) {
  const lessons = useLessons({}, terms.length > 0).data
  if (!terms.length) return []
  // La lezione elaborata più recente: lì si aprono i pannelli della lezione, dello Studio e della zen.
  const lesson = (Array.isArray(lessons) ? lessons : []).filter(l => l.phases?.rewrite === 'VALID')
    .reduce<{ id: number; data: string } | undefined>((last, l) => (!last || l.data > last.data ? l : last), undefined)
  const entries = searchSettings(query, SCREEN_ENTRIES, id => SCREENS.find(s => s.id === id)!.label)
  return SCREENS.flatMap(({ id, label }) => {
    const to = screenAddress(id, lesson?.id)
    const found = entries.filter(entry => entry.section === id)
    return to && (found.length || terms.every(term => normalizeText(label).includes(term))) ? [{ id, label, to, found }] : []
  })
}

function ScreenResults({ screens }: { screens: ReturnType<typeof useScreenResults> }) {
  return screens.map(({ id, label, to, found }) => (
      <Fragment key={id}>
        <Link to={to} className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-body text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground">
          <PanelRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {label}
        </Link>
        {found.length > 0 && <FoundEntries name={label} entries={found.map(entry => ({ key: entry.label, label: entry.label, to }))} />}
      </Fragment>
  ))
}

function FoundEntries({ name, entries }: { name: string; entries: { key: string; label: string; to: To }[] }) {
  return (
    <ul aria-label={`Voci in ${name}`} className="mb-1 flex flex-col">
      {entries.map((entry) => (
        <li key={entry.key}>
          <Link
            to={entry.to}
            state={{ voce: entry.label }}
            className="flex min-h-9 items-center rounded-lg py-1.5 pl-9.5 pr-3 text-body text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground max-md:min-h-11"
          >
            {entry.label}
          </Link>
        </li>
      ))}
    </ul>
  )
}

function FeedbackNavLink({ phone }: { phone: boolean }) {
  return (
    <NavLink
      to="/impostazioni/feedback"
      data-testid="link-bug-feedback"
      className={({ isActive }) =>
        cn(
          'flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-body transition-colors',
          phone ? 'border-b py-3' : '',
          isActive
            ? 'bg-muted font-medium text-foreground'
            : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground',
        )
      }
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Bug className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0">
          Bug e feedback
          {phone && <span className="mt-1 block text-meta font-normal text-muted-foreground">Segnala un problema o un&apos;idea</span>}
        </span>
      </span>
      {phone && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
    </NavLink>
  )
}

/** «Supporta RT» sotto Guida, nascosto solo se mancano tutti gli URL (donazioni, Telegram e Discord).
 * Apre la pagina interna (/impostazioni/supporta). Blu fisso con testo bianco: contrasto uguale in tema chiaro e scuro. */
function SupportButton() {
  return <NavLink to="/impostazioni/supporta" data-testid="link-sostieni-rt"
    className={({ isActive }) => cn(
      'mt-4 flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2.5 text-body font-semibold text-white shadow-sm hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-300',
      isActive && 'ring-2 ring-inset ring-blue-300',
    )}>
    <Heart className="size-4 shrink-0 fill-current" aria-hidden />
    Supporta RT
  </NavLink>
}

/** Sulla pagina Lavorazione senza #: se manca il componente del motore (pallino acceso), porta
 * una volta ai Componenti. Gli href restano fissi, così la navigazione non cambia col pallino. */
function ScrollToMissingComponent() {
  const { hash } = useLocation()
  const { missing } = useComponentNotice()
  const done = useRef(false)
  useEffect(() => {
    if (hash || missing.length === 0 || done.current) return
    const target = document.getElementById('componenti')
    if (!target) return
    done.current = true
    target.scrollIntoView?.({ block: 'start' })
  }, [hash, missing])
  return null
}

function ScrollToHash() {
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash) return
    const id = decodeURIComponent(hash.slice(1))
    window.dispatchEvent(new CustomEvent('rt-settings-reveal', { detail: { id } }))
    const target = document.getElementById(id)
    for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true
    }
    target?.scrollIntoView?.({ block: 'start' })
  }, [hash])
  return null
}

export function SettingsIndexPage() {
  const { hash } = useLocation()
  const targets: Record<string, string> = { telegram: 'telegram', cartella: 'info-aggiornamenti', 'job-paralleli': 'lavorazione', trascrizione: 'lavorazione', componenti: 'lavorazione', presentazioni: 'lavorazione', preferenze: 'aspetto' }
  if (targets[hash.slice(1)]) return <SettingsRedirect section={targets[hash.slice(1)]} />
  return <AppearanceSettingsPage />
}
export function SetupWizardPage() { return <WithSettings>{s => <SetupWizard settings={s} />}</WithSettings> }
export function TelegramConnectPage() {
  const settings = useSettings()
  return <TelegramConnectScreen settings={settings.data} />
}
export function AppearanceSettingsPage() {
  return (
    <WithSettings>
      {(s) => (
        <SettingsPage title="Aspetto" description="Tema, stati delle unità, copia, PDF e comportamento della finestra.">
          <AppearanceSection settings={s} />
          <StartAtLoginSection settings={s} />
          <CloseActionSection settings={s} />
          <ScrollToHash />
        </SettingsPage>
      )}
    </WithSettings>
  )
}
export function QuestionsSettingsPage() { return <QuestionsSettingsSection /> }
export function SubjectsCalendarSettingsPage() { return <SubjectsCalendarSection /> }
export function EditorSettingsPage() { return <EditorShortcutsSection /> }
export function ProcessingSettingsPage() {
  return (
    <WithSettings>
      {(s) => (
        <SettingsPage
          title="Lavorazione delle lezioni"
          description="Trascrizione, scaletta, fonti predefinite, arricchimento e parallelismo."
        >
          <TranscriptionSection settings={s} />
          <ComponentsSection />
          <OutlineSettingsSection settings={s} />
          <SourceDefaultsSection />
          <EnrichmentSettingsSection settings={s} />
          <SpeedSection settings={s} />
          <SpendLimitSection settings={s} />
          <ScrollToHash />
          <ScrollToMissingComponent />
        </SettingsPage>
      )}
    </WithSettings>
  )
}
export function ModelsSettingsPage() {
  return (
    <WithSettings>
      {(s) => (
        <SettingsPage title="Modelli e connessioni" description="Modelli per fase, provider, chiavi API e stima dei costi.">
          <CloudSection />
          <PhasesSection settings={s} />
          <ConnectionsSection settings={s} />
          <SettingsGroup id="avanzate" title="Avanzate" titleInfo="Routing secondario, classificatore e testo dei prompt.">
            <SettingsDisclosure id="route" label="Route avanzate" summary="Primaria e secondaria">
              <RoutesSection settings={s} />
            </SettingsDisclosure>
            <SettingsDisclosure id="modelli-decisionali" label="Modelli decisionali" summary="Classificatore e mappature">
              <div className="flex flex-col gap-6">
                <ClassifierSettingsSection />
                <DecisionModelSection />
              </div>
            </SettingsDisclosure>
            <SettingsDisclosure id="prompt" label="Istruzioni dei prompt" summary="Testo dei prompt">
              <PromptEditorSection />
            </SettingsDisclosure>
          </SettingsGroup>
          <ScrollToHash />
        </SettingsPage>
      )}
    </WithSettings>
  )
}
export function TelegramSettingsPage() {
  return (
    <WithSettings>
      {(s) => (
        <SettingsPage title="Telegram" description="Notifiche nella tua chat personale quando una lezione è pronta o serve una tua decisione.">
          <TelegramSection settings={s} />
          {s.telegram.enabled && <NotificationsCard />}
          <ScrollToHash />
        </SettingsPage>
      )}
    </WithSettings>
  )
}
export function DeviceSettingsPage() { return <DeviceAccessSection /> }
/** Ricrea la lezione di esempio; spento se una lezione con il suo titolo c'è già. */
const SAMPLE_LESSON_TITLE = 'Introduzione a RT'
function SampleLessonRow() {
  const lessons = useLessons()
  const client = useQueryClient()
  const navigate = useNavigate()
  const create = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/lessons/sample')),
    onSuccess: (res) => {
      void client.invalidateQueries({ queryKey: ['lessons'] })
      void navigate(`/lezioni/${res.lesson_id}`)
    },
  })
  const exists = (Array.isArray(lessons.data) ? lessons.data : []).some((l) => l.titolo?.trim() === SAMPLE_LESSON_TITLE)
  const unavailable = lessons.isLoading ? 'Controllo le lezioni…' : exists ? 'c\'è già una lezione «Introduzione a RT»' : null
  return (
    <SettingsRow
      label="Lezione di esempio"
      description={create.isError ? <span className="text-danger">{errorMessage(create.error)}</span> : 'Una lezione già elaborata per provare RT, gratis.'}
      compactControl
      testId="settings-sample-lesson"
      control={<IconButton label="Crea la lezione di esempio" icon={Sparkles} unavailable={unavailable} disabled={create.isPending} onClick={() => create.mutate()} />}
    />
  )
}
function InfoActions() {
  const logout = useLogout()
  const navigate = useNavigate()
  const desktopApp = isDesktopApp()
  return (
    <SettingsGroup title="Configurazione">
      <SettingsRow
        label="Configurazione guidata"
        description="Rivedi connessioni, modelli e Telegram passo passo."
        compactControl
        control={<IconLink to={SETUP_PATH} label="Configurazione guidata" icon={Wand2} />}
      />
      <SampleLessonRow />
      {!desktopApp && (
        <SettingsRow
          label="Scollega questo dispositivo"
          compactControl
          control={
            <IconButton
              label="Scollega questo dispositivo"
              icon={LogOut}
              disabled={logout.isPending}
              onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
            />
          }
        />
      )}
    </SettingsGroup>
  )
}
export function InfoSettingsPage() {
  return (
    <SettingsPage title="Info e aggiornamenti" description="Versione di RT, aggiornamenti, novità e spazio su disco.">
      <InfoSection />
      <InfoActions />
      <ScrollToHash />
    </SettingsPage>
  )
}
export function AvanzateSettingsPage() {
  return (
    <SettingsPage title="Avanzate" description="Cartelle dati, backup, diagnostica, accesso locale e chiusura di RT.">
      <AvanzateSection />
      <ScrollToHash />
    </SettingsPage>
  )
}

