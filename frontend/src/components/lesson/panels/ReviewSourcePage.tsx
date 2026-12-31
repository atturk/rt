import { useSources, type SourceItem } from '@/api/sources'
import { ArchivePageView } from '@/components/archive/ArchivePageView'
import { Button } from '@/components/ui/button'
import { hasPages, isImageName } from '@/lib/sourceDefaults'

const nameOf = (path: string) => path.split(/[/\\]/).at(-1)?.normalize('NFC').toLowerCase() ?? ''

function citedPage(proof: string, sources: SourceItem[]) {
  const citation = proof.normalize('NFC').toLowerCase()
  const [reference, ...otherReferences] = citation.matchAll(/\b(?:slide|pagin[ae]|pag\.?)\s*(\d+)\b/g)
  if (!reference || otherReferences.length) return null
  const page = Number(reference[1])
  if (!Number.isSafeInteger(page) || page < 1) return null

  // La verifica salva la prova come testo libero. Apri una pagina solo se la citazione è univoca.
  const before = citation.slice(0, reference.index).trim().replace(/[\s,;:·–—«»“”"-]+$/u, '')
  const after = citation.slice(reference.index + reference[0].length)
  const postfix = after.match(/^\s+(?:di|del(?:la|le|lo)?|dal(?:la|le|lo)?)\s+[«“"]?(.+)/u)?.[1]
  const unnamed = /^(?:trascritto\s+e)?$/u.test(before) && !postfix
  const matches = new Map<string, SourceItem>()
  for (const source of sources) {
    if (source.tipo !== 'materiale' || !source.impronta) continue
    const total = source.pagine_totali ?? (isImageName(source.nome) ? 1 : null)
    if (total == null ? !hasPages(source.nome) : page > total) continue
    if (source.pagine?.length && !source.pagine.includes(page)) continue

    const names = [nameOf(source.nome), nameOf(source.file)].filter(Boolean)
    const named = names.some(name => {
      // Lo spazio può far parte del nome. «Altra dispensa.pdf» non identifica «dispensa.pdf».
      // Dopo «. » o «; » comincia un altro riferimento (prima il trascritto, poi le slide).
      if (before.endsWith(name) && /(?:^|[:[«“"]|[.;]\s)\s*$/u.test(before.slice(0, -name.length))) return true
      return postfix?.startsWith(name) && /^(?:$|[\s,;:)\]»”"]|\.(?:\s|$))/u.test(postfix.slice(name.length))
    })
    if (unnamed || named) matches.set(source.impronta, source)
  }
  if (matches.size !== 1) return null
  const [source] = matches.values()
  return { source, page }
}

export default function ReviewSourcePage({ lessonId, proof }: { lessonId: number; proof: string }) {
  const sources = useSources(lessonId)
  if (sources.isPending) return <p role="status" className="text-meta text-muted-foreground">Carico la fonte…</p>
  if (sources.isError) return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-meta text-muted-foreground">Impossibile caricare le fonti.</p>
      <Button variant="outline" size="sm" className="h-(--control-size)" onClick={() => void sources.refetch()}>Riprova</Button>
    </div>
  )
  const match = citedPage(proof, sources.data.sources)
  if (!match) return <p role="status" className="text-meta text-muted-foreground">Pagina della fonte non individuata.</p>

  return (
    <div className="space-y-2">
      <p className="text-meta text-muted-foreground">{match.source.nome} · Pagina {match.page}</p>
      <ArchivePageView key={match.source.impronta} sha={match.source.impronta} page={match.page} fit={false} loading="lazy" />
    </div>
  )
}
