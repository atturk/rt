import { type ReactNode } from 'react'
import { Link } from 'react-router'
import { slugify } from '@/lib/guideDocs'
import { cn } from '@/lib/utils'

const imageModules = import.meta.glob('../../../../docs/guida/immagini/*', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

// Icone dell'app nelle pagine: «:icona-<nome>:» → docs/guida/icone/<nome>.svg, generate da
// lucide-react con scripts/icone-guida.mjs (stesso componente usato nei pulsanti dell'app).
const iconModules = import.meta.glob('../../../../docs/guida/icone/*.svg', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>
const guideIcons = new Map(
  Object.entries(iconModules).map(([path, svg]) => [path.replace(/^.*\/(.+)\.svg$/, '$1'), svg]),
)

function rewriteGuideUrl(url: string, basePath: '/guida' | '/aiuto'): string {
  if (basePath === '/guida') return url
  if (url === '/guida' || url.startsWith('/guida/') || url.startsWith('/guida#') || url.startsWith('/guida?')) {
    return `${basePath}${url.slice('/guida'.length)}`
  }
  return url
}

function renderInline(text: string, basePath: '/guida' | '/aiuto' = '/guida'): ReactNode[] {
  // Regex per catturare inline code, link, bold, italic
  const parts: ReactNode[] = []
  let remaining = text
  let key = 0

  while (remaining) {
    // Prova a fare match del primo costrutto inline
    // 1. Link [label](url)
    const linkMatch = remaining.match(/^\[([^\]]+)\]\(([^)]+)\)/)
    if (linkMatch) {
      const [full, label, url] = linkMatch
      if (url.startsWith('/') || url.startsWith('#')) {
        parts.push(
          <Link key={key++} to={rewriteGuideUrl(url, basePath)} className="text-link underline hover:text-foreground">
            {renderInline(label, basePath)}
          </Link>,
        )
      } else {
        parts.push(
          <a
            key={key++}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link underline hover:text-foreground"
          >
            {renderInline(label, basePath)}
          </a>,
        )
      }
      remaining = remaining.slice(full.length)
      continue
    }

    // 2. Icona dell'app :icona-nome:
    const iconMatch = remaining.match(/^:icona-([a-z0-9]+(?:-[a-z0-9]+)*):/)
    if (iconMatch) {
      const svg = guideIcons.get(iconMatch[1])
      if (svg) {
        parts.push(
          <span
            key={key++}
            data-testid={`guida-icona-${iconMatch[1]}`}
            className="mr-1 inline-block size-[1.15em] align-[-0.2em] text-foreground [&_svg]:size-full [&_svg]:stroke-[1.7]"
            // SVG del repository (docs/guida/icone), non testo dell'utente.
            dangerouslySetInnerHTML={{ __html: svg }}
          />,
        )
      }
      remaining = remaining.slice(iconMatch[0].length)
      continue
    }

    // 3. Inline code `code`
    const codeMatch = remaining.match(/^`([^`]+)`/)
    if (codeMatch) {
      const [full, codeText] = codeMatch
      parts.push(
        <code key={key++} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
          {codeText}
        </code>,
      )
      remaining = remaining.slice(full.length)
      continue
    }

    // 4. Bold **bold**
    const boldMatch = remaining.match(/^\*\*([^*]+)\*\*/)
    if (boldMatch) {
      const [full, boldText] = boldMatch
      parts.push(<strong key={key++} className="font-semibold">{renderInline(boldText, basePath)}</strong>)
      remaining = remaining.slice(full.length)
      continue
    }

    // 5. Italic *italic*
    const italicMatch = remaining.match(/^\*([^*]+)\*/)
    if (italicMatch) {
      const [full, italicText] = italicMatch
      parts.push(<em key={key++} className="italic">{renderInline(italicText, basePath)}</em>)
      remaining = remaining.slice(full.length)
      continue
    }

    // Testo normale fino al prossimo carattere speciale [ ` * :
    const nextSpecial = remaining.search(/[[`*:]/)
    if (nextSpecial === -1) {
      parts.push(remaining)
      break
    } else if (nextSpecial === 0) {
      // Carattere speciale non corrispondente a un pattern valido, trattalo come testo
      parts.push(remaining[0])
      remaining = remaining.slice(1)
    } else {
      parts.push(remaining.slice(0, nextSpecial))
      remaining = remaining.slice(nextSpecial)
    }
  }

  return parts
}

// Icone in testa a una cella: restano a sinistra e il nome va a capo accanto, non sotto.
const LEADING_ICONS = /^((?::icona-[a-z0-9]+(?:-[a-z0-9]+)*:\s*(?:›\s*)?)+)(.*)$/

function renderCell(text: string, basePath: '/guida' | '/aiuto'): ReactNode {
  const m = text.match(LEADING_ICONS)
  if (!m || !m[2].trim()) return renderInline(text, basePath)
  return (
    <span className="flex items-start">
      <span className="shrink-0 whitespace-nowrap">{renderInline(m[1].trim(), basePath)}</span>
      <span className="min-w-0">{renderInline(m[2].trim(), basePath)}</span>
    </span>
  )
}

interface GuideSectionBlock {
  title: string
  anchor: string
  body: ReactNode[]
}

/** Pagina della guida nello stile delle Impostazioni: titolo e introduzione in testa,
 * poi ogni sezione «##» come gruppo con etichetta sopra una card. */
export function GuideMarkdown({ markdown, basePath = '/guida' }: { markdown: string; basePath?: '/guida' | '/aiuto' }) {
  const lines = markdown.split(/\r?\n/)
  const intro: ReactNode[] = []
  const sections: GuideSectionBlock[] = []
  let pageTitle: ReactNode = null
  // Dove finiscono i blocchi: introduzione o corpo della sezione corrente.
  let elements: ReactNode[] = intro

  let inCodeBlock = false
  let codeBlockLines: string[] = []
  let listType: 'ul' | 'ol' | null = null
  let listItems: string[] = []
  let listStart = 1
  let tableLines: string[] = []
  let paragraphLines: string[] = []
  let blockquoteLines: string[] = []
  let key = 0

  // Righe consecutive di testo = un solo paragrafo, come nel Markdown standard (e nel sito).
  const flushParagraph = () => {
    if (paragraphLines.length === 0) return
    elements.push(
      <p key={key++} className="my-3 leading-relaxed text-foreground">
        {renderInline(paragraphLines.join(' '), basePath)}
      </p>,
    )
    paragraphLines = []
  }

  const flushList = () => {
    flushParagraph()
    if (!listType || listItems.length === 0) return
    const Tag = listType
    elements.push(
      <Tag key={key++} start={listType === 'ol' && listStart !== 1 ? listStart : undefined} className={listType === 'ul' ? 'my-3 list-disc pl-5' : 'my-3 list-decimal pl-5'}>
        {listItems.map((item, i) => (
          <li key={i} className="my-1">
            {renderInline(item, basePath)}
          </li>
        ))}
      </Tag>,
    )
    listType = null
    listItems = []
  }

  // Tabella Markdown: riga di intestazione, riga «| --- |», poi le righe dei dati.
  const splitRow = (row: string) => row.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
  const flushTable = () => {
    if (tableLines.length === 0) return
    const rows = tableLines.map(splitRow)
    tableLines = []
    const hasHeader = rows.length > 1 && rows[1].every((c) => /^:?-{2,}:?$/.test(c))
    const head = hasHeader ? rows[0] : null
    const body = hasHeader ? rows.slice(2) : rows
    elements.push(
      <div key={key++} className="my-4 overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-left text-body">
          {head && (
            <thead className="bg-muted/40">
              <tr>{head.map((c, i) => <th key={i} className="border-b px-3 py-2 font-semibold">{renderInline(c, basePath)}</th>)}</tr>
            </thead>
          )}
          <tbody>
            {body.map((r, i) => (
              <tr key={i} className="border-b last:border-b-0 align-top">
                {r.map((c, j) => <td key={j} className="px-3 py-2">{renderCell(c, basePath)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    )
  }

  const flushBlockquote = () => {
    if (blockquoteLines.length === 0) return
    const text = blockquoteLines.join('\n')
    const isNote = text.includes('[!NOTE]')
    const isTip = text.includes('[!TIP]')
    const isWarning = text.includes('[!WARNING]')
    const cleanText = text
      .replace(/^\[!(NOTE|TIP|WARNING)\]\s*/i, '')
      .trim()

    let toneClass = 'border-l-4 border-border bg-muted/30 text-foreground'
    if (isNote) toneClass = 'border-l-4 border-accent bg-accent/10 text-foreground'
    if (isTip) toneClass = 'border-l-4 border-emerald-500 bg-emerald-500/10 text-foreground'
    if (isWarning) toneClass = 'border-l-4 border-amber-500 bg-amber-500/10 text-foreground'

    elements.push(
      <blockquote key={key++} className={`my-4 rounded-r-md p-3 ${toneClass}`}>
        <p className="m-0 leading-relaxed">{renderInline(cleanText, basePath)}</p>
      </blockquote>,
    )
    blockquoteLines = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    // Fenced code block
    if (trimmed.startsWith('```')) {
      if (inCodeBlock) {
        elements.push(
          <pre
            key={key++}
            className="my-4 overflow-x-auto rounded-lg border bg-muted/60 p-3 font-mono text-[13px] leading-relaxed"
          >
            <code>{codeBlockLines.join('\n')}</code>
          </pre>,
        )
        inCodeBlock = false
        codeBlockLines = []
      } else {
        flushList()
        flushBlockquote()
        flushTable()
        inCodeBlock = true
      }
      continue
    }

    if (inCodeBlock) {
      codeBlockLines.push(line)
      continue
    }

    // Table
    if (trimmed.startsWith('|')) {
      flushList()
      flushBlockquote()
      tableLines.push(trimmed)
      continue
    } else if (tableLines.length > 0) {
      flushTable()
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      flushList()
      blockquoteLines.push(trimmed.slice(1).trim())
      continue
    } else if (blockquoteLines.length > 0) {
      flushBlockquote()
    }

    // Blank line
    if (!trimmed) {
      flushList()
      continue
    }

    // Image on a line of its own: ![alt](immagini/name.png)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/)
    if (imgMatch) {
      flushList()
      flushBlockquote()
      const altText = imgMatch[1]
      const rawPath = imgMatch[2].trim()
      const fileName = rawPath.replace(/^(\.\/)?immagini\//, '')
      const matchKey = Object.keys(imageModules).find(
        (k) => k.endsWith('/' + fileName) || k === fileName,
      )
      const url = matchKey ? imageModules[matchKey] : null
      if (url) {
        elements.push(
          <img
            key={key++}
            src={url}
            alt={altText}
            loading="lazy"
            className="my-4 max-w-full rounded border border-border/60"
          />,
        )
      } else {
        elements.push(
          <p key={key++} className="my-3 italic text-muted-foreground">
            {altText}
          </p>,
        )
      }
      continue
    }

    // Headings
    if (trimmed.startsWith('# ')) {
      flushList()
      pageTitle = renderInline(trimmed.slice(2).trim(), basePath)
      continue
    }

    if (trimmed.startsWith('## ')) {
      flushList()
      const title = trimmed.slice(3).trim()
      const section: GuideSectionBlock = { title, anchor: slugify(title), body: [] }
      sections.push(section)
      elements = section.body
      continue
    }

    if (trimmed.startsWith('### ')) {
      flushList()
      const title = trimmed.slice(4).trim()
      elements.push(
        <h3 key={key++} className="mt-5 mb-2 text-body font-semibold text-foreground">
          {renderInline(title, basePath)}
        </h3>,
      )
      continue
    }

    // Unordered list
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      if (listType !== 'ul') {
        flushList()
        listType = 'ul'
      }
      listItems.push(trimmed.slice(2).trim())
      continue
    }

    // Ordered list
    const olMatch = trimmed.match(/^(\d+)\.\s+(.*)$/)
    if (olMatch) {
      if (listType !== 'ol') {
        flushList()
        listType = 'ol'
        listStart = Number(olMatch[1]) || 1
      }
      listItems.push(olMatch[2].trim())
      continue
    }

    // Regular paragraph
    // Riga che continua la voce di elenco precedente (senza riga vuota in mezzo)
    if (listType && listItems.length > 0) {
      listItems[listItems.length - 1] += ' ' + trimmed
      continue
    }
    paragraphLines.push(trimmed)
  }

  flushList()
  flushBlockquote()
  flushTable()

  // Margini interni: niente spazio sopra il primo blocco e sotto l'ultimo di ogni card.
  const flow = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0'
  return (
    <div className="flex max-w-3xl flex-col gap-8 text-body leading-relaxed text-foreground">
      {(pageTitle || intro.length > 0) && (
        <header className="flex flex-col gap-1">
          {pageTitle && <h1 className="text-heading font-semibold tracking-tight">{pageTitle}</h1>}
          {intro.length > 0 && <div className={cn('text-muted-foreground [&_p]:text-muted-foreground', flow)}>{intro}</div>}
        </header>
      )}
      {sections.map((section, i) => {
        const headingId = `${section.anchor || 'sezione'}-titolo-${i}`
        return (
          <section
            key={i}
            id={section.anchor}
            aria-labelledby={headingId}
            className="flex min-w-0 scroll-mt-20 flex-col gap-2"
          >
            <h2 id={headingId} className="group flex items-center gap-2 px-1 text-body font-semibold text-foreground">
              <a href={`#${section.anchor}`} className="hover:underline">
                {renderInline(section.title, basePath)}
              </a>
              <a
                href={`#${section.anchor}`}
                className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                aria-label={`Link alla sezione ${section.title}`}
              >
                #
              </a>
            </h2>
            {section.body.length > 0 && (
              <div className={cn('min-w-0 rounded-lg border bg-card px-4 py-3', flow)}>{section.body}</div>
            )}
          </section>
        )
      })}
    </div>
  )
}
