/** Normalizza fine riga, spazi finali, a capo in fondo, zeri iniziali dei timecode e ./assets/images/. */
export function normalizeMarkdown(md: string): string {
  return md
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^(?:0(\d):(\d{2})|0(\d):(\d{2}):(\d{2}))$/gm, (_, m1, s1, h2, m2, s2) =>
      h2 !== undefined ? `${h2}:${m2}:${s2}` : `${m1}:${s1}`)
    .replace(/(!\[[^\]]*\]\()\.\/assets\/images\//g, '$1assets/images/')
    .replace(/\n+$/, '')
}

/** Firma ordinata di tutte le occorrenze `unità:nome` nel Markdown (rileva copie e spostamenti). */
export function imageOccurrencesSignature(doc: string): string {
  const occurrences: string[] = []
  let currentUnit = ''
  const regex = /!\[[^\]]*\]\((?:\.\/)?assets\/images\/([A-Za-z0-9_.-]+)(?:#[^)]*)?\)/g
  for (const line of doc.split(/\r?\n/)) {
    const sub = /^###\s+(\d+(?:\.\d+)*)/.exec(line)
    if (sub) {
      currentUnit = sub[1]
    } else {
      const macro = /^##\s+(\d+)/.exec(line)
      if (macro) currentUnit = macro[1]
    }
    regex.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = regex.exec(line)) !== null) {
      occurrences.push(`${currentUnit}:${m[1]}`)
    }
  }
  occurrences.sort()
  return occurrences.join('\n')
}
