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
