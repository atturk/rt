export type Temml = typeof import('temml').default

/**
 * Delimitatori espliciti: $$…$$, \[…\], \(…\) e $…$. Per $…$ valgono le regole di Pandoc
 * (niente spazio dopo il $ di apertura e prima di quello di chiusura, niente cifra dopo),
 * così "costa 5$ e 10$" o "da $5 a $10" restano testo. Le stesse regole le applica l'API
 * (rt/core/markdown_render.py), che consegna le formule intatte in un solo nodo di testo.
 * Una formula non attraversa mai una riga vuota: un `$$` rimasto spaiato resta testo invece di
 * accoppiarsi con il `$$` di un paragrafo successivo e trasformare in formula tutto il resto.
 */
export const DELIMITED = /(\$\$(?:(?!\n[ \t]*\n)[\s\S])+?\$\$|\\\[(?:(?!\n[ \t]*\n)[\s\S])+?\\\]|\\\((?:(?!\n[ \t]*\n)[\s\S])+?\\\)|(?<![\\$\d])\$(?!\$)(?! )[^$\n]+?(?<![ \\])\$(?!\d))/g

let loading: Promise<Temml> | null = null
/** Temml una volta sola per sessione: pesa, e serve sia alla lettura sia all'editor. */
export function loadTemml(): Promise<Temml> {
  loading ??= import('temml').then((m) => m.default)
  return loading
}

const ESC_MAP: Record<string, string> = {
  '\t': '\\t',
  '\x08': '\\b',
  '\x0c': '\\f',
}

const REPAIR_N = /\n(?=(?:abla|eq|otin|ot|eg|ewline|leq|geq|mid|exists|parallel|subseteq|cong|sim)(?![a-zA-Z]))/g
const REPAIR_R = /\r(?=(?:ho|ight|angle|ceil|floor)(?![a-zA-Z])|m\{)/g

// "\u0000mathrm" nel JSON del modello: un carattere di controllo (non tab, backspace, form feed,
// a capo o ritorno carrello) davanti a lettere sta per la barra del comando.
// oxlint-disable-next-line no-control-regex
const CONTROL_AS_BACKSLASH = /[\x00-\x07\x0b\x0e-\x1f\x7f](?=[a-zA-Z])/g
const MATH_PREFIX = /(?<![a-zA-Z])\\?ath(rm|bf|it|cal|bb|sf)\{/g
// Comandi rimasti senza barra nelle lezioni già salvate ("mathrm{K^+}", "beta^0"): stessi elenchi
// di rt/core/encoding.py, solo nomi che in una formula non sono mai lettere qualunque.
const BARE_BRACE =
  /(?<![a-zA-Z\\])(?:mathrm|mathbf|mathit|mathcal|mathbb|mathsf|operatorname|text|textbf|textit|frac|dfrac|tfrac|sqrt|overline|underline)(?=\s*\{)/g
const BARE_WORD = new RegExp(
  '(?<![a-zA-Z\\\\])(?:' +
    'alpha|beta|gamma|delta|epsilon|varepsilon|zeta|theta|vartheta|iota|kappa|lambda|sigma|varphi|omega|' +
    'Gamma|Delta|Theta|Lambda|Sigma|Omega|Phi|Psi|' +
    'times|cdot|cdots|ldots|leq|geq|neq|approx|equiv|propto|infty|partial|nabla|' +
    'rightarrow|leftarrow|Rightarrow|Leftarrow|leftrightarrow|rightleftharpoons|longrightarrow|' +
    'sqrt|circ' +
    ')(?![a-zA-Z])',
  'g',
)
// Argomenti testuali (\text{beta test}): le parole lì dentro restano parole.
const TEXT_ARGUMENT = /(\\(?:text|textbf|textit|textrm|mathrm|operatorname|mbox)\s*\{[^{}]*\})/

function restoreBareCommands(source: string): string {
  return source
    .replace(BARE_BRACE, '\\$&')
    .split(TEXT_ARGUMENT)
    .map((part, i) => (i % 2 ? part : part.replace(BARE_WORD, '\\$&')))
    .join('')
}

/**
 * Nel JSON dell'LLM "\frac" o "\theta" con una sola barra diventano form feed o tab seguiti
 * dal resto del comando: dentro una formula si rimette la barra (come rt/core/encoding.py).
 */
export function repairLatexEscapes(source: string, display: boolean = false): string {
  const isDisplay =
    display ||
    (source.startsWith('$$') && source.endsWith('$$')) ||
    (source.startsWith('\\[') && source.endsWith('\\]'))
  const repaired = source
    // oxlint-disable-next-line no-control-regex
    .replace(/([\t\x08\x0c])(?=[a-zA-Z])/g, (_, ch) => ESC_MAP[ch] ?? ch)
    .replace(REPAIR_N, '\\n')
    .replace(REPAIR_R, '\\r')
    .replace(CONTROL_AS_BACKSLASH, '\\')
    .replace(/\\(?:trm|rm|textrm)\s*\{/g, '\\mathrm{')
    .replace(MATH_PREFIX, (_, kind) => `\\math${kind}{`)
    // oxlint-disable-next-line no-control-regex
    .replace(isDisplay ? /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g : /[\x00-\x1f\x7f]/g, '')
  return restoreBareCommands(repaired)
}

export function mathElement(temml: Temml, rawSource: string, display: boolean, original: string): Node {
  const source = repairLatexEscapes(rawSource, display)
  const holder = window.document.createElement('span')
  // trust: false (predefinito) esclude \href, \class e simili; una formula non valida resta testo.
  // L'output è MathML generato da Temml, che fa l'escape del testo della formula.
  holder.innerHTML = temml.renderToString(source.trim(), { displayMode: display, throwOnError: false, annotate: true })
  const math = holder.querySelector('math')
  if (!math) return window.document.createTextNode(original) // formula non valida: resta il testo
  math.setAttribute('aria-label', source.trim())
  math.setAttribute('data-rt-source', original)
  math.classList.add('rt-math')
  return math
}

export function delimiters(token: string): [string, boolean] {
  if (token.startsWith('$$')) return [token.slice(2, -2), true]
  if (token.startsWith('\\[')) return [token.slice(2, -2), true]
  if (token.startsWith('\\(')) return [token.slice(2, -2), false]
  return [token.slice(1, -1), false]
}

/**
 * Riconosce solo delimitatori LaTeX espliciti nei nodi testuali e ignora code/pre.
 * Temml si carica solo se il documento contiene formule, fuori dal bundle principale.
 */
export async function renderDelimitedMath(root: HTMLElement): Promise<void> {
  const walker = window.document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  for (let current = walker.nextNode() as Text | null; current; current = walker.nextNode() as Text | null) {
    if (current.parentElement?.closest('code,pre,script,style,math')) continue
    if (current.data.search(DELIMITED) >= 0) texts.push(current) // search ignora lastIndex, matchAll no
  }
  if (texts.length === 0) return
  const temml = await loadTemml()
  for (const text of texts) {
    if (!text.isConnected && !root.contains(text)) continue // il documento è cambiato nel frattempo
    const value = text.data
    const fragment = window.document.createDocumentFragment()
    let previous = 0
    for (const match of value.matchAll(DELIMITED)) {
      const index = match.index ?? 0
      fragment.append(value.slice(previous, index))
      const [source, display] = delimiters(match[0])
      fragment.append(mathElement(temml, source, display, match[0]))
      previous = index + match[0].length
    }
    fragment.append(value.slice(previous))
    text.replaceWith(fragment)
  }
}
