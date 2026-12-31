import { useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { Activity, Archive, BookOpen, Calendar, ChevronRight, CircleHelp, Compass, Download, FileArchive, FileText, GraduationCap, Image as ImageIcon, Info, Keyboard, KeyRound, LifeBuoy, List, Lock, type LucideIcon, Plus, RotateCcw, Search, Settings, ShieldCheck, Smartphone, Workflow, X } from 'lucide-react'

import { PageBody, PageHeader } from '@/components/shell/PageHeader'
import { GuideMarkdown } from '@/components/guide/GuideMarkdown'
import { Select } from '@/components/ui/select'
import { guidePath } from '@/lib/guide'
import { getGuidePage, getGuidePages, searchGuide, type GuidePage as GuideDocPage, type GuideSearchResult } from '@/lib/guideDocs'
import { useIsPhone } from '@/lib/phone'
import { useGuideReturnAddress } from '@/lib/returnAddress'
import { cn } from '@/lib/utils'

/** Icona di ogni argomento nella barra laterale, come le sezioni delle Impostazioni. */
const PAGE_ICONS: Record<string, LucideIcon> = {
  index: BookOpen,
  installazione: Download,
  'chiavi-e-costi': KeyRound,
  lezioni: List,
  'nuova-lezione': Plus,
  lezione: FileText,
  dettagli: Info,
  verifica: ShieldCheck,
  domande: CircleHelp,
  arricchimento: ImageIcon,
  studio: GraduationCap,
  bussola: Compass,
  scorciatoie: Keyboard,
  ripasso: RotateCcw,
  calendario: Calendar,
  archivio: Archive,
  lavorazioni: Activity,
  impostazioni: Settings,
  'altri-dispositivi': Smartphone,
  'dati-e-backup': FileArchive,
  'come-funziona': Workflow,
  problemi: LifeBuoy,
  privacy: Lock,
}

function useGuideController(basePath: '/guida' | '/aiuto') {
  const { pagina } = useParams<{ pagina?: string }>()
  const location = useLocation()
  const navigate = useNavigate()

  const [query, setQuery] = useState('')
  const [searchParams] = useSearchParams()
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (searchParams.get('cerca') === '1' && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [searchParams, location.key])

  const activeSlug = pagina || 'index'
  const activePage: GuideDocPage = useMemo(() => {
    return getGuidePage(activeSlug) || getGuidePage('index')!
  }, [activeSlug])

  const allPages = useMemo(() => getGuidePages(), [])

  const searchResults = useMemo(() => {
    return query.trim() ? searchGuide(query) : []
  }, [query])

  // Gestione dello scorrimento verso l'ancora indicata nell'hash (#ancora)
  useEffect(() => {
    if (query) return
    const hash = location.hash.replace(/^#/, '')
    if (hash) {
      const timer = setTimeout(() => {
        const el = document.getElementById(hash)
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      }, 50)
      return () => clearTimeout(timer)
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
  }, [location.pathname, location.hash, query])

  const topicTarget = (slug: string, anchor?: string) => {
    const base = slug === 'index' ? '' : slug
    return guidePath(anchor ? `${base}#${anchor}` : base, basePath)
  }

  return {
    navigate,
    query,
    setQuery,
    searchInputRef,
    activeSlug,
    activePage,
    allPages,
    searchResults,
    topicTarget,
  }
}

function GuideSearchBox({
  query,
  onChange,
  onClear,
  inputRef,
}: {
  query: string
  onChange: (value: string) => void
  onClear: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <input
        ref={inputRef}
        type="search"
        role="searchbox"
        aria-label="Cerca nella guida"
        placeholder="Cerca nella guida…"
        title="Minuscole e accenti non contano"
        value={query}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-input bg-card py-2 pl-9 pr-9 text-body text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-search-cancel-button]:hidden"
      />
      {query && (
        <button
          type="button"
          onClick={onClear}
          aria-label="Cancella ricerca"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}

function GuideTopicSelect({
  pages,
  activeSlug,
  onSelect,
}: {
  pages: GuideDocPage[]
  activeSlug: string
  onSelect: (slug: string) => void
}) {
  return (
    <Select
      aria-label="Argomento della guida"
      value={activeSlug}
      onChange={(e) => onSelect(e.target.value)}
      className="h-(--control-size) w-full rounded-lg text-body text-foreground"
    >
      {pages.map((p) => (
        <option key={p.slug} value={p.slug}>
          {p.title}
        </option>
      ))}
    </Select>
  )
}

function GuideSearchResultsView({
  query,
  results,
  onSelect,
}: {
  query: string
  results: GuideSearchResult[]
  onSelect: (res: GuideSearchResult) => void
}) {
  return (
    <section className="flex max-w-3xl flex-col gap-2" data-testid="guide-search-results">
      <p className="px-1 text-meta font-medium text-muted-foreground">
        {results.length === 0
          ? `Nessun risultato per «${query}».`
          : `${results.length} risultat${results.length === 1 ? 'o' : 'i'} per «${query}»`}
      </p>
      {results.length > 0 && (
        <ul className="min-w-0 divide-y divide-border/60 rounded-lg border bg-card">
          {results.map((res, i) => {
            const Icon = PAGE_ICONS[res.pageSlug] ?? FileText
            return (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => onSelect(res)}
                  className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
                >
                  <Icon className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-1.5 text-body font-medium text-foreground">
                      <span>{res.pageTitle}</span>
                      {res.sectionTitle !== res.pageTitle && (
                        <>
                          <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
                          <span>{res.sectionTitle}</span>
                        </>
                      )}
                    </span>
                    <span className="line-clamp-2 text-meta text-muted-foreground">{res.snippet}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function GuideArticleView({
  activePage,
  basePath,
}: {
  activePage: GuideDocPage | undefined
  basePath: '/guida' | '/aiuto'
}) {
  return (
    <article className="min-w-0" data-testid="guide-article">
      {activePage ? (
        <GuideMarkdown markdown={activePage.raw} basePath={basePath} />
      ) : (
        <p className="text-muted-foreground">Pagina non trovata.</p>
      )}
    </article>
  )
}

export function GuidePage() {
  const phone = useIsPhone()
  // Indietro riporta alla pagina da cui si è entrati nella guida (Impostazioni comprese).
  const backTarget = useGuideReturnAddress()
  const {
    navigate,
    query,
    setQuery,
    searchInputRef,
    activeSlug,
    activePage,
    allPages,
    searchResults,
    topicTarget,
  } = useGuideController('/guida')

  const searchBox = (
    <GuideSearchBox
      query={query}
      onChange={setQuery}
      onClear={() => setQuery('')}
      inputRef={searchInputRef}
    />
  )

  return (
    <div className="flex min-h-dvh flex-col bg-background" data-testid="guide-page">
      <PageHeader title="Guida di RT" back={{ to: backTarget, label: 'Indietro' }} />
      <PageBody className="md:px-5">
        <div className="flex min-w-0 gap-8">
          {/* Argomenti a sinistra, come le sezioni delle Impostazioni */}
          {!phone && (
            <aside
              aria-label="Argomenti della guida"
              className="sticky top-20 flex h-fit max-h-[calc(100vh-6rem)] w-64 shrink-0 flex-col gap-3 overflow-y-auto"
            >
              {searchBox}
              <nav aria-label="Argomenti" className="flex flex-col gap-0.5">
                {allPages.map((p) => {
                  const Icon = PAGE_ICONS[p.slug] ?? FileText
                  const selected = !query.trim() && p.slug === activeSlug
                  return (
                    <NavLink
                      key={p.slug}
                      to={topicTarget(p.slug)}
                      end
                      onClick={() => setQuery('')}
                      aria-current={selected ? 'page' : undefined}
                      className={cn(
                        'flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-body transition-colors',
                        selected
                          ? 'bg-muted font-medium text-foreground'
                          : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground',
                      )}
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0">{p.title}</span>
                    </NavLink>
                  )
                })}
              </nav>
            </aside>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-6">
            {phone && (
              <div className="flex flex-col gap-3">
                {searchBox}
                <GuideTopicSelect
                  pages={allPages}
                  activeSlug={activeSlug}
                  onSelect={(slug) => {
                    setQuery('')
                    navigate(topicTarget(slug))
                  }}
                />
              </div>
            )}

            {query.trim() ? (
              <GuideSearchResultsView
                query={query}
                results={searchResults}
                onSelect={(res) => {
                  setQuery('')
                  navigate(topicTarget(res.pageSlug, res.anchor))
                }}
              />
            ) : (
              <GuideArticleView activePage={activePage} basePath="/guida" />
            )}
          </div>
        </div>
      </PageBody>
    </div>
  )
}

/** Versione compatta della guida per la finestra separata (/aiuto), senza Layout né «Indietro». */
export function GuideWindowPage() {
  const {
    navigate,
    query,
    setQuery,
    searchInputRef,
    activeSlug,
    activePage,
    allPages,
    searchResults,
    topicTarget,
  } = useGuideController('/aiuto')

  useEffect(() => {
    window.rtNavigate = (to: string) => {
      setQuery('')
      navigate(to)
    }
    return () => {
      delete window.rtNavigate
    }
  }, [navigate, setQuery])

  return (
    <div className="flex min-h-dvh flex-col bg-background" data-testid="guide-window-page">
      <header className="sticky top-0 z-10 border-b border-border/60 bg-background/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl flex-col gap-2.5">
          <GuideSearchBox
            query={query}
            onChange={setQuery}
            onClear={() => setQuery('')}
            inputRef={searchInputRef}
          />
          <GuideTopicSelect
            pages={allPages}
            activeSlug={activeSlug}
            onSelect={(slug) => {
              setQuery('')
              navigate(topicTarget(slug))
            }}
          />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-5 [&_section]:scroll-mt-28">
        {query.trim() ? (
          <GuideSearchResultsView
            query={query}
            results={searchResults}
            onSelect={(res) => {
              setQuery('')
              navigate(topicTarget(res.pageSlug, res.anchor))
            }}
          />
        ) : (
          <GuideArticleView activePage={activePage} basePath="/aiuto" />
        )}
      </main>
    </div>
  )
}
