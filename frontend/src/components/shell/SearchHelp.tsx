import { Info } from 'lucide-react'

import { Tooltip } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const COMMON: [string, string][] = [
  ['docente:ferri', 'proprio quel docente'],
  ['materia:pat*', '* vale qualsiasi testo'],
  ['-rene', 'senza questa parola'],
  ['rene or cuore', 'almeno una delle due'],
  ['"plesso brachiale"', 'parole di fila'],
]
const EXAMPLES = {
  lezioni: [...COMMON, ['is:finita', 'anche nuova, iniziata, pronta'], ['prop:domande=0', 'anche unità, media, durata']],
  domande: [...COMMON, ['tipo:quiz is:sbagliata', 'anche scadenza, da-porre'], ['rated:7', 'risposte negli ultimi 7 giorni']],
} satisfies Record<string, [string, string][]>

/** «i» accanto a un campo di ricerca: esempi della sintassi, spiegata per intero in docs/guida/ricerca.md. */
export function SearchHelp({ of, className }: { of: keyof typeof EXAMPLES; className?: string }) {
  return (
    <Tooltip side="bottom" openOnClick content={
      <span className="grid grid-cols-[auto_auto] gap-x-3 gap-y-1">
        {EXAMPLES[of].map(([query, meaning]) => <span key={query} className="contents"><code className="whitespace-nowrap">{query}</code><span>{meaning}</span></span>)}
      </span>
    }>
      {(trigger) => (
        <button type="button" aria-label="Informazioni su come cercare" {...trigger}
          className={cn('inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}>
          <Info className="size-3.5" aria-hidden />
        </button>
      )}
    </Tooltip>
  )
}

/** Sotto «nessun risultato»: i filtri scritti che non esistono. */
export function UnknownFilters({ names }: { names: readonly string[] }) {
  return names.length > 0 && (
    <p className="text-meta text-muted-foreground" data-testid="search-unknown">
      {names.length === 1 ? 'Filtro che non esiste' : 'Filtri che non esistono'}: {names.join(', ')}
    </p>
  )
}
