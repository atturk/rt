import { normalizeText } from './text'

/**
 * Ricerca con la sintassi del browser di Anki (https://docs.ankiweb.net/searching.html):
 * parole in AND, `or`, `-`, parentesi, virgolette, `*` e `_`, `campo:valore`, `w:`, `re:`, `is:`,
 * `prop:` e `rated:`. Cosa differisce: maiuscole e accenti non contano mai, le virgolette possono
 * essere tipografiche, e una ricerca scritta a metà non è un errore (serve mentre si digita).
 */
export type SearchSchema<T> = {
  /** Testi in cui cercano le parole senza campo. */
  text: (item: T) => readonly string[]
  /** Valori di `campo:`; basta che ne corrisponda uno, per intero. Nessun valore = campo vuoto. */
  fields: Record<string, (item: T) => readonly string[]>
  /** Campi data (AAAA-MM-GG), che si confrontano anche con `data:>=01/10/2026`. */
  dates?: Record<string, (item: T) => string>
  is: Record<string, (item: T) => boolean>
  prop: Record<string, (item: T) => number | null | undefined>
  /** Giorno (AAAA-MM-GG) di `rated:`. */
  rated: (item: T) => string | null | undefined
}

export type CompiledSearch<T> = {
  /** Senza niente da cercare: corrisponde tutto. */
  empty: boolean
  test: (item: T) => boolean
  /** Filtri che non esistono, come scritti: «docnte:», «is:boh». */
  unknown: string[]
}

/** Carattere letto; `literal` se era dopo una barra rovesciata, quindi non è un comando. */
type Char = { c: string; literal: boolean }
type Token = { kind: '(' } | { kind: ')' } | { kind: 'or' } | { kind: 'term'; negated: boolean; chars: Char[] }
type Test<T> = (item: T, text: () => string) => boolean

const QUOTES = /["“”„‟«»″〃]/
const SPACE = /\s/

function tokenize(query: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < query.length) {
    const c = query[i]
    if (SPACE.test(c)) { i++; continue }
    if (c === '(' || c === ')') { tokens.push(c === '(' ? { kind: '(' } : { kind: ')' }); i++; continue }
    const start = i
    // Un trattino da solo è testo («Anatomia - Arti»).
    const negated = c === '-' && i + 1 < query.length && !/[\s)]/.test(query[i + 1])
    if (negated) i++
    if (negated && query[i] === '(') { tokens.push({ kind: 'term', negated: true, chars: [] }); continue }
    const chars: Char[] = []
    let quoted = false
    for (; i < query.length; i++) {
      const char = query[i]
      if (char === '\\' && i + 1 < query.length) chars.push({ c: query[++i], literal: true })
      else if (QUOTES.test(char)) quoted = !quoted
      else if (!quoted && (SPACE.test(char) || char === '(' || char === ')')) break
      else chars.push({ c: char, literal: false })
    }
    const word = query.slice(start, i).toLowerCase()
    if (word === 'or') tokens.push({ kind: 'or' })
    else if (word !== 'and' && chars.length) tokens.push({ kind: 'term', negated, chars })
  }
  return tokens
}

const plain = (text: string) => normalizeText(text.replace(/[’‘ʼ]/g, "'"))
const key = (chars: readonly Char[]) => plain(chars.map(({ c }) => c).join(''))

const ANY = '\uE000'
const ONE = '\uE001'

/** Espressione per un valore con i caratteri jolly; `any` e `one` sono ciò che valgono `*` e `_`. */
function pattern(chars: readonly Char[], any = '[^]*', one = '[^]'): string {
  return plain(chars.map(({ c, literal }) => literal ? c : c === '*' ? ANY : c === '_' ? ONE : c).join(''))
    .replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
    .replace(new RegExp(`${ANY}+`, 'g'), any).replaceAll(ONE, one)
}

/** L'espressione di `re:` si tiene com'è scritta; solo `\"` e `\:` perdono la barra. */
function userRegex(chars: readonly Char[]): RegExp | null {
  const source = chars.map(({ c, literal }) => literal && c !== ':' && !QUOTES.test(c) ? `\\${c}` : c).join('')
  try { return new RegExp(source.normalize('NFD').replace(/\p{M}/gu, ''), 'i') } catch { return null }
}

const startsWith = (chars: readonly Char[], prefix: string) =>
  chars.length >= prefix.length && [...prefix].every((c, i) => !chars[i].literal && chars[i].c.toLowerCase() === c)

const COMPARE = /^(<=|>=|!=|=|<|>)\s*(.+)$/

function compare(left: number | string, operator: string, right: number | string): boolean {
  switch (operator) {
    case '<': return left < right
    case '<=': return left <= right
    case '>': return left > right
    case '>=': return left >= right
    case '!=': return left !== right
    default: return left === right
  }
}

/** 1/10/2026, 01-10-2026 e 2026-10-01 → 2026-10-01; null se non è una data intera. */
function isoDate(text: string): string | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  const italian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text)
  const [y, m, d] = iso ? iso.slice(1) : italian ? [italian[3], italian[2], italian[1]] : []
  return y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null
}

/** Il giorno di `days` giorni fa, oggi compreso: 1 è oggi, come in Anki. */
function daysAgo(days: number, now: Date): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function textTest<T>(chars: readonly Char[]): Test<T> {
  if (!chars.some(({ c, literal }) => !literal && (c === '*' || c === '_'))) {
    const needle = key(chars)
    return (_, text) => text().includes(needle)
  }
  const regex = new RegExp(pattern(chars, '[^]*?'))
  return (_, text) => regex.test(text())
}

export function compileSearch<T>(query: string, schema: SearchSchema<T>, now = new Date()): CompiledSearch<T> {
  const unknown: string[] = []
  const never = (written: string): Test<T> => { unknown.push(written); return () => false }

  const term = (chars: Char[]): Test<T> => {
    const colon = chars.findIndex(({ c, literal }) => c === ':' && !literal)
    if (colon <= 0) return textTest(chars)
    const name = key(chars.slice(0, colon))
    const value = chars.slice(colon + 1)
    const wanted = key(value)
    const own = <V>(map: Record<string, V> | undefined, k: string) => map && Object.hasOwn(map, k) ? map[k] : undefined

    if (name === 'nc') return value.length ? term(value) : () => true
    if (name === 'w') {
      const regex = new RegExp(`(^|[^\\p{L}\\p{N}])${pattern(value, '[\\p{L}\\p{N}]*', '[\\p{L}\\p{N}]')}($|[^\\p{L}\\p{N}])`, 'u')
      return (_, text) => regex.test(text())
    }
    if (name === 're') {
      const regex = userRegex(value)
      return regex ? (_, text) => regex.test(text()) : never(`re:${wanted}`)
    }
    if (name === 'is') {
      const check = own(schema.is, wanted)
      return check ? item => check(item) : never(`is:${wanted}`)
    }
    if (name === 'rated') {
      const days = Number(wanted)
      if (!Number.isInteger(days) || days < 1) return never(`rated:${wanted}`)
      const since = daysAgo(days, now)
      return item => (schema.rated(item) ?? '') >= since
    }
    if (name === 'prop') {
      const [, prop, operator, number] = /^([^<>=!]+)(<=|>=|!=|=|<|>)(.+)$/.exec(wanted) ?? []
      const read = own(schema.prop, prop ?? '')
      const right = Number((number ?? '').replace(',', '.'))
      if (!read || Number.isNaN(right)) return never(`prop:${wanted}`)
      return item => { const left = read(item); return left != null && compare(left, operator, right) }
    }
    const read = own(schema.fields, name)
    // Non è un campo: resta testo, come «Diabete: le complicanze» copiato da un titolo.
    if (!read) {
      if (/^[\p{L}-]+$/u.test(name) && value.length) unknown.push(`${name}:`)
      return textTest(chars)
    }
    const date = own(schema.dates, name)
    const comparison = date && COMPARE.exec(wanted)
    if (date && comparison) {
      const right = isoDate(comparison[2])
      return right ? item => { const left = date(item); return left !== '' && compare(left, comparison[1], right) } : never(`${name}:${wanted}`)
    }
    const regex = startsWith(value, 're:') ? userRegex(value.slice(3)) : new RegExp(`^${pattern(value)}$`)
    if (!regex) return never(`${name}:${wanted}`)
    return item => {
      const values = read(item)
      return values.length ? values.some(text => regex.test(plain(text))) : regex.test('')
    }
  }

  const tokens = tokenize(query)
  let at = 0
  // `or` lega meno della sequenza: «a or b c» è «a or (b c)». I pezzi mancanti si ignorano.
  const parseOr = (depth: number): Test<T> | null => {
    const branches: Test<T>[] = []
    let terms: Test<T>[] = []
    const close = () => {
      if (terms.length) { const all = terms; branches.push((item, text) => all.every(test => test(item, text))) }
      terms = []
    }
    while (at < tokens.length) {
      const token = tokens[at++]
      if (token.kind === ')') { if (depth) break; continue }
      if (token.kind === 'or') { close(); continue }
      let test: Test<T> | null
      if (token.kind === '(') test = parseOr(depth + 1)
      else if (token.chars.length) test = term(token.chars)
      else { at++; test = parseOr(depth + 1) }
      if (!test) continue
      const positive = test
      terms.push(token.kind === 'term' && token.negated ? (item, text) => !positive(item, text) : positive)
    }
    close()
    return branches.length ? (item, text) => branches.some(test => test(item, text)) : null
  }
  const root = parseOr(0)
  return {
    empty: root === null,
    unknown: [...new Set(unknown)],
    test: item => {
      if (!root) return true
      let text: string | null = null
      return root(item, () => text ??= plain(schema.text(item).join('\n')))
    },
  }
}
